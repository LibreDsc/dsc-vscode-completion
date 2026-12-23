// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import * as fs from 'fs';
import * as path from 'path';
import { CancellationToken, DocumentLink, DocumentLinkParams } from 'vscode-languageserver';
import { URI } from 'vscode-uri';
import { collectIncludePaths, normalizeIncludePath } from '../language/includePaths';
import { parse } from '../language/yamlDoc';
import { ServerContext, isDscTextDocument, isJsonTextDocument, toRange } from './context';

/**
 * The directory that relative include paths of a document start from. Undefined for a document
 * that isn't a file where the server runs, such as one that was never saved.
 */
export function includeBaseDirectory(uri: string): string | undefined {
    try {
        const parsed = URI.parse(uri);
        return parsed.scheme === 'file' || parsed.scheme === 'vscode-remote' ? path.dirname(parsed.fsPath) : undefined;
    } catch {
        return undefined;
    }
}

export function resolveIncludePath(baseDir: string, rawPath: string): string {
    return path.resolve(baseDir, normalizeIncludePath(rawPath));
}

export async function isExistingIncludeFile(filePath: string): Promise<boolean> {
    try {
        return (await fs.promises.stat(filePath)).isFile();
    } catch {
        return false;
    }
}

export async function checkIncludeFiles(baseDir: string, rawPaths: Iterable<string>): Promise<Map<string, boolean>> {
    const unique = [...new Set(rawPaths)];
    const results = await Promise.all(
        unique.map(async rawPath => [rawPath, await isExistingIncludeFile(resolveIncludePath(baseDir, rawPath))] as const),
    );
    return new Map(results);
}

/** Clickable links for literal file paths in `Microsoft.DSC/Include` instances. */
export async function provideDocumentLinks(ctx: ServerContext, params: DocumentLinkParams, token: CancellationToken): Promise<DocumentLink[]> {
    const document = ctx.documents.get(params.textDocument.uri);
    if (!document || !isDscTextDocument(document)) {
        return [];
    }
    const baseDir = includeBaseDirectory(document.uri);
    if (!baseDir) {
        return [];
    }
    const parsed = parse(document.getText(), isJsonTextDocument(document));
    const safeEntries = collectIncludePaths(parsed, ctx.registry).filter(entry => !entry.issue);
    if (safeEntries.length === 0) {
        return [];
    }

    const existing = await checkIncludeFiles(baseDir, safeEntries.map(entry => entry.rawPath));
    if (token.isCancellationRequested) {
        return [];
    }

    const documentUri = URI.parse(document.uri);
    const links: DocumentLink[] = [];
    for (const entry of safeEntries) {
        if (!existing.get(entry.rawPath)) {
            continue;
        }
        const targetPath = resolveIncludePath(baseDir, entry.rawPath);
        const target = documentUri.scheme === 'file'
            ? URI.file(targetPath)
            : documentUri.with({ path: URI.file(targetPath).path, query: '', fragment: '' });
        links.push({
            range: toRange(document, entry.range),
            target: target.toString(),
            tooltip: `Open ${entry.rawPath}`,
        });
    }
    return links;
}
