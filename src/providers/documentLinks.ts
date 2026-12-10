// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { isJsonDocument } from '../config';
import { ResourceRegistry } from '../discovery/resourceRegistry';
import { getIncludeLinks } from '../language/includePaths';
import { parse } from '../language/yamlDoc';

export function resolveIncludePath(baseDir: string, rawPath: string): string {
    return path.resolve(baseDir, rawPath);
}

export function isExistingIncludeFile(filePath: string): boolean {
    try {
        return fs.statSync(filePath).isFile();
    } catch {
        return false;
    }
}

/** Provides clickable links for literal file paths in `Microsoft.DSC/Include` instances. */
export class DscDocumentLinkProvider implements vscode.DocumentLinkProvider {
    constructor(private readonly registry: ResourceRegistry) {}

    provideDocumentLinks(document: vscode.TextDocument): vscode.DocumentLink[] {
        if (document.uri.scheme !== 'file') {
            return [];
        }
        const baseDir = path.dirname(document.uri.fsPath);
        const parsed = parse(document.getText(), isJsonDocument(document));
        const specs = getIncludeLinks(parsed, this.registry, {
            baseDir,
            fileExists: (dir, rawPath) => isExistingIncludeFile(resolveIncludePath(dir, rawPath)),
        });

        return specs.map(spec => {
            const range = new vscode.Range(
                document.positionAt(spec.range.start),
                document.positionAt(spec.range.end),
            );
            const link = new vscode.DocumentLink(range, vscode.Uri.file(resolveIncludePath(baseDir, spec.rawPath)));
            link.tooltip = `Open ${spec.rawPath}`;
            return link;
        });
    }
}
