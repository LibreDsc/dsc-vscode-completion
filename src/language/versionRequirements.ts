// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import { DscKnowledge, OffsetRange, PathSegment, ResourceInfo } from '../types';
import { DocModel, InstanceInfo } from './docModel';
import { isExpression } from './expressions';
import { compareVersions, parseSemanticRequirement, parseSemanticVersion, refusedAsPrerelease, resourceVersionSatisfies, satisfies } from './versions';
import { Node, ParsedDocument, findPair, rangeOf, scalarString } from './yamlDoc';

/** A version that a document asks for: of dsc itself, or of the resource of one instance. */
export interface VersionRequirement {
    /** The requirement the way it is written, such as `>=1.2.0`. */
    required: string;
    /** Path of the value, for example `['directives', 'version']`. */
    path: PathSegment[];
    /** The key together with its value. */
    range: OffsetRange;
    /** The instance that sets the requirement with `requireVersion`; absent for `directives.version`. */
    instance?: InstanceInfo;
    /** The resource of that instance. */
    resource?: ResourceInfo;
    /** The versions this computer has, newest first. Empty when that isn't known. */
    installed: string[];
    /** The installed version that dsc uses: the newest that meets the requirement. */
    match?: string;
    /** Undefined when it can't be told: the requirement can't be read, or no version is known. */
    met?: boolean;
    /** An installed pre-release is turned down only for being a pre-release. */
    prerelease?: string;
}

/** Every installed version of a resource, newest first. */
export function installedVersions(resource: ResourceInfo): string[] {
    const versions = resource.versions && resource.versions.length > 0 ? resource.versions : resource.version ? [resource.version] : [];
    return [...versions].sort((a, b) => compareVersions(b, a));
}

function requirementAt(map: unknown, key: string, path: PathSegment[]): Pick<VersionRequirement, 'required' | 'path' | 'range'> | undefined {
    const pair = findPair(map, key);
    const required = scalarString(pair?.value)?.trim();
    const start = rangeOf(pair?.key as Node | undefined)?.start;
    const end = rangeOf(pair?.value as Node | undefined)?.end;
    if (!required || isExpression(required) || start === undefined || end === undefined) {
        return undefined;
    }
    return { required, path: [...path, key], range: { start, end } };
}

function dscRequirement(parsed: ParsedDocument, knowledge: DscKnowledge): VersionRequirement | undefined {
    const written = requirementAt(findPair(parsed.doc.contents, 'directives')?.value, 'version', ['directives']);
    if (!written) {
        return undefined;
    }
    const installed = knowledge.getDscVersion();
    const requirement: VersionRequirement = { ...written, installed: installed ? [installed] : [] };
    const wanted = parseSemanticRequirement(written.required);
    const version = installed ? parseSemanticVersion(installed) : undefined;
    if (installed && wanted && version) {
        requirement.met = satisfies(wanted, version);
        requirement.match = requirement.met ? installed : undefined;
        requirement.prerelease = refusedAsPrerelease(wanted, version) ? installed : undefined;
    }
    return requirement;
}

function resourceRequirement(instance: InstanceInfo, knowledge: DscKnowledge): VersionRequirement | undefined {
    const written = requirementAt(instance.map, 'requireVersion', instance.path);
    if (!written) {
        return undefined;
    }
    const resource = instance.type && !isExpression(instance.type) ? knowledge.getResource(instance.type) : undefined;
    const installed = resource ? installedVersions(resource) : [];
    const requirement: VersionRequirement = { ...written, instance, resource, installed };
    const verdicts = installed.map(version => resourceVersionSatisfies(written.required, version));
    if (installed.length > 0 && verdicts.every(verdict => verdict !== undefined)) {
        const index = verdicts.indexOf(true);
        requirement.met = index >= 0;
        requirement.match = installed[index];
        const wanted = parseSemanticRequirement(written.required);
        requirement.prerelease = wanted && !requirement.met
            ? installed.find(version => {
                const semantic = parseSemanticVersion(version);
                return !!semantic && refusedAsPrerelease(wanted, semantic);
            })
            : undefined;
    }
    return requirement;
}

/**
 * The versions a document requires, with what this computer has. dsc reads the version of itself
 * from `directives.version` of the document, and the version of a resource from `requireVersion`
 * of an instance.
 */
export function versionRequirements(parsed: ParsedDocument, model: DocModel, knowledge: DscKnowledge): VersionRequirement[] {
    const found: VersionRequirement[] = [];
    const dsc = dscRequirement(parsed, knowledge);
    if (dsc) {
        found.push(dsc);
    }
    for (const instance of model.instances) {
        const requirement = resourceRequirement(instance, knowledge);
        if (requirement) {
            found.push(requirement);
        }
    }
    return found;
}

function list(versions: string[], quote: (version: string) => string): string {
    const quoted = versions.map(quote);
    return quoted.length > 1 ? `${quoted.slice(0, -1).join(', ')} and ${quoted[quoted.length - 1]}` : quoted[0] ?? '';
}

/** What this computer has of the thing a requirement is about, as the end of a sentence. */
function installedText(requirement: VersionRequirement, quote: (version: string) => string): string {
    if (!requirement.resource) {
        return `DSC ${list(requirement.installed, quote)}`;
    }
    return `${requirement.installed.length > 1 ? 'versions' : 'version'} ${list(requirement.installed, quote)}`;
}

function prereleaseNote(requirement: VersionRequirement, quote: (version: string) => string): string {
    return requirement.prerelease
        ? ` ${quote(requirement.prerelease)} is a pre-release, and a pre-release only meets a requirement that names a pre-release of the same version.`
        : '';
}

/** Says what a requirement that isn't met asks for and what this computer has instead. */
export function unmetVersionMessage(requirement: VersionRequirement): string {
    const plain = (version: string): string => version;
    const subject = requirement.resource
        ? `This instance requires ${requirement.resource.type} '${requirement.required}'`
        : `This document requires DSC '${requirement.required}'`;
    return `${subject}, and this computer has ${installedText(requirement, plain)}.${prereleaseNote(requirement, plain)}`;
}

/** Markdown that says what this computer has for a requirement, and whether that is enough. */
export function describeInstalled(requirement: VersionRequirement): string | undefined {
    if (requirement.installed.length === 0) {
        return undefined;
    }
    const code = (version: string): string => `\`${version}\``;
    const subject = requirement.resource ? ` of ${requirement.resource.type}` : '';
    const has = `This computer has ${installedText(requirement, code)}${subject}`;
    if (requirement.met === undefined) {
        return `${has}.`;
    }
    if (!requirement.met) {
        const verdict = requirement.installed.length > 1 ? 'none of which meets' : "which doesn't meet";
        return `${has}, ${verdict} \`${requirement.required}\`.${prereleaseNote(requirement, code)}`;
    }
    return requirement.installed.length > 1
        ? `${has}. ${code(requirement.match ?? '')} is the newest that meets \`${requirement.required}\`.`
        : `${has}, which meets \`${requirement.required}\`.`;
}
