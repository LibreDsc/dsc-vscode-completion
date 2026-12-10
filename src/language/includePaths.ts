// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import { DscKnowledge, OffsetRange } from '../types';
import { buildModel } from './docModel';
import { isExpression } from './expressions';
import { ParsedDocument, findPair, isScalar, rangeOf, valueOffsetMapper } from './yamlDoc';

export type IncludeProperty = 'configurationFile' | 'parametersFile';

export type IncludePathIssue = 'escapesBaseDir' | 'driveRelative' | 'uncOrDevice';

export interface IncludePathEntry {
    property: IncludeProperty;
    rawPath: string;
    range: OffsetRange;
    issue?: IncludePathIssue;
}

export interface IncludeFileChecker {
    /** Directory of the document, when it lives on disk. */
    baseDir?: string;
    /** Returns true when the referenced include file exists on disk. */
    fileExists(baseDir: string, rawPath: string): boolean;
}

export interface IncludeLinkSpec {
    property: IncludeProperty;
    rawPath: string;
    range: OffsetRange;
}

const INCLUDE_RESOURCE_TYPE = 'microsoft.dsc/include';
const INCLUDE_PROPERTIES: readonly IncludeProperty[] = ['configurationFile', 'parametersFile'];

/** Normalizes Windows backslashes to POSIX forward slashes so path resolution works on every OS. */
export function normalizeIncludePath(rawPath: string): string {
    return rawPath.replace(/\\/g, '/');
}

function isUncOrDevicePath(rawPath: string): boolean {
    return /^[\\/]{2}/.test(rawPath);
}

function isDriveRelativePath(rawPath: string): boolean {
    return /^[A-Za-z]:(?![\\/])/.test(rawPath);
}

function isAbsoluteIncludePath(rawPath: string): boolean {
    return rawPath.startsWith('/') || rawPath.startsWith('\\') || /^[A-Za-z]:[\\/]/.test(rawPath);
}

/**
 * True when a relative path navigates above the document's folder via `..`.
 * In-folder traversals like `sub/../base.dsc.yaml` normalize within the folder and return false.
 */
export function escapesBaseDir(rawPath: string): boolean {
    if (isUncOrDevicePath(rawPath) || isAbsoluteIncludePath(rawPath)) {
        return false;
    }
    if (isDriveRelativePath(rawPath)) {
        return true;
    }
    let depth = 0;
    for (const segment of rawPath.split(/[\\/]/)) {
        if (segment === '' || segment === '.') {
            continue;
        }
        if (segment === '..') {
            depth--;
            if (depth < 0) {
                return true;
            }
        } else {
            depth++;
        }
    }
    return false;
}

/** Classifies unsupported or escaping include paths before any filesystem access. */
export function getIncludePathIssue(rawPath: string): IncludePathIssue | undefined {
    if (isUncOrDevicePath(rawPath)) {
        return 'uncOrDevice';
    }
    if (isDriveRelativePath(rawPath)) {
        return 'driveRelative';
    }
    if (escapesBaseDir(rawPath)) {
        return 'escapesBaseDir';
    }
    return undefined;
}

/** Collects literal `configurationFile` and `parametersFile` entries from `Microsoft.DSC/Include` instances. */
export function collectIncludePaths(parsed: ParsedDocument, knowledge?: DscKnowledge): IncludePathEntry[] {
    const entries: IncludePathEntry[] = [];
    const model = buildModel(parsed, knowledge);

    for (const instance of model.instances) {
        if (instance.type?.toLowerCase() !== INCLUDE_RESOURCE_TYPE) {
            continue;
        }
        const properties = instance.propertiesPair?.value;
        for (const property of INCLUDE_PROPERTIES) {
            const node = findPair(properties, property)?.value;
            if (!isScalar(node) || typeof node.value !== 'string' || node.value.length === 0) {
                continue;
            }
            if (isExpression(node.value)) {
                continue;
            }
            const mapper = valueOffsetMapper(parsed, node);
            const range = mapper
                ? { start: mapper(0), end: Math.max(mapper(0), mapper(node.value.length)) }
                : rangeOf(node);
            if (!range) {
                continue;
            }
            // DSC unescapes a leading `[[` to a literal `[` at runtime.
            const rawPath = node.value.startsWith('[[') ? node.value.slice(1) : node.value;
            entries.push({
                property,
                rawPath,
                range,
                issue: getIncludePathIssue(rawPath),
            });
        }
    }

    return entries;
}

/** Returns include path entries that are safe to resolve and exist on disk. */
export function getIncludeLinks(
    parsed: ParsedDocument,
    knowledge: DscKnowledge | undefined,
    checker: IncludeFileChecker,
): IncludeLinkSpec[] {
    if (!checker.baseDir) {
        return [];
    }
    const baseDir = checker.baseDir;
    const links: IncludeLinkSpec[] = [];
    for (const entry of collectIncludePaths(parsed, knowledge)) {
        if (!entry.issue && checker.fileExists(baseDir, entry.rawPath)) {
            links.push({ property: entry.property, rawPath: entry.rawPath, range: entry.range });
        }
    }
    return links;
}
