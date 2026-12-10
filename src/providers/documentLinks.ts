// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { isJsonDocument } from '../config';
import { ResourceRegistry } from '../discovery/resourceRegistry';
import { collectIncludePaths, normalizeIncludePath } from '../language/includePaths';
import { parse } from '../language/yamlDoc';

export function isSupportedIncludeUri(uri: vscode.Uri): boolean {
    return uri.scheme === 'file' || uri.scheme === 'vscode-remote';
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

/** Provides clickable links for literal file paths in `Microsoft.DSC/Include` instances. */
export class DscDocumentLinkProvider implements vscode.DocumentLinkProvider {
    constructor(private readonly registry: ResourceRegistry) {}

    async provideDocumentLinks(
        document: vscode.TextDocument,
        token: vscode.CancellationToken,
    ): Promise<vscode.DocumentLink[]> {
        if (!isSupportedIncludeUri(document.uri)) {
            return [];
        }
        const baseDir = path.dirname(document.uri.fsPath);
        const parsed = parse(document.getText(), isJsonDocument(document));
        const safeEntries = collectIncludePaths(parsed, this.registry).filter(entry => !entry.issue);
        if (safeEntries.length === 0) {
            return [];
        }

        const existing = await checkIncludeFiles(baseDir, safeEntries.map(entry => entry.rawPath));
        if (token.isCancellationRequested) {
            return [];
        }

        const links: vscode.DocumentLink[] = [];
        for (const entry of safeEntries) {
            if (!existing.get(entry.rawPath)) {
                continue;
            }
            const targetPath = resolveIncludePath(baseDir, entry.rawPath);
            const targetUri = document.uri.scheme === 'file'
                ? vscode.Uri.file(targetPath)
                : document.uri.with({ path: vscode.Uri.file(targetPath).path, query: '', fragment: '' });
            const range = new vscode.Range(
                document.positionAt(entry.range.start),
                document.positionAt(entry.range.end),
            );
            const link = new vscode.DocumentLink(range, targetUri);
            link.tooltip = `Open ${entry.rawPath}`;
            links.push(link);
        }

        return links;
    }
}
