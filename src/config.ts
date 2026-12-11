// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import * as vscode from 'vscode';

/** File names Microsoft DSC tooling recognises as configuration documents. */
const DSC_FILE_PATTERN = /\.dsc(\.config)?\.(ya?ml|json)$/i;

export const DOCUMENT_SELECTOR: vscode.DocumentSelector = [
    { language: 'yaml', pattern: '**/*.dsc.{yaml,yml}' },
    { language: 'yaml', pattern: '**/*.dsc.config.{yaml,yml}' },
    { language: 'json', pattern: '**/*.dsc.json' },
    { language: 'json', pattern: '**/*.dsc.config.json' },
    { language: 'jsonc', pattern: '**/*.dsc.json' },
    { language: 'jsonc', pattern: '**/*.dsc.config.json' },
];

export function isDscDocument(document: vscode.TextDocument): boolean {
    return ['yaml', 'json', 'jsonc'].includes(document.languageId) && DSC_FILE_PATTERN.test(document.fileName);
}

export function isJsonDocument(document: vscode.TextDocument): boolean {
    return document.languageId === 'json' || document.languageId === 'jsonc';
}

export interface Settings {
    dscPath: string | undefined;
    useMcp: boolean;
    adaptedResources: boolean;
    validate: boolean;
    codeLens: boolean;
    semanticHighlighting: boolean;
    parseExpressions: boolean;
    hoverValues: boolean;
    traceLevel: string;
}

export function getSettings(): Settings {
    const config = vscode.workspace.getConfiguration('dsc');
    return {
        dscPath: config.get<string>('path') || undefined,
        useMcp: config.get<boolean>('discovery.useMcp', true),
        adaptedResources: config.get<boolean>('discovery.adaptedResources', true),
        validate: config.get<boolean>('validation.enabled', true),
        codeLens: config.get<boolean>('codeLens.enabled', true),
        semanticHighlighting: config.get<boolean>('semanticHighlighting.enabled', true),
        parseExpressions: config.get<boolean>('server.parseExpressions', true),
        hoverValues: config.get<boolean>('hover.showValues', true),
        traceLevel: config.get<string>('run.traceLevel', 'warn'),
    };
}
