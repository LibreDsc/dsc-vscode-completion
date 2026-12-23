// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import * as vscode from 'vscode';
import { DSC_FILE_PATTERN, DSC_LANGUAGE_IDS, Settings, isJsonLanguage, readSettings } from './settings';

/** The documents the language server is asked about. */
export const DOCUMENT_SELECTOR: { language: string; pattern: string }[] = [
    { language: 'yaml', pattern: '**/*.dsc.{yaml,yml}' },
    { language: 'yaml', pattern: '**/*.dsc.config.{yaml,yml}' },
    { language: 'json', pattern: '**/*.dsc.json' },
    { language: 'json', pattern: '**/*.dsc.config.json' },
    { language: 'jsonc', pattern: '**/*.dsc.json' },
    { language: 'jsonc', pattern: '**/*.dsc.config.json' },
];

export function isDscDocument(document: vscode.TextDocument): boolean {
    return DSC_LANGUAGE_IDS.includes(document.languageId) && DSC_FILE_PATTERN.test(document.fileName);
}

export function isJsonDocument(document: vscode.TextDocument): boolean {
    return isJsonLanguage(document.languageId);
}

export function getSettings(): Settings {
    const config = vscode.workspace.getConfiguration('dsc');
    return readSettings(key => config.get(key));
}

/** The `dsc` settings section as plain data, the form the language server takes it in. */
export function settingsSection(): unknown {
    return JSON.parse(JSON.stringify(vscode.workspace.getConfiguration('dsc')));
}
