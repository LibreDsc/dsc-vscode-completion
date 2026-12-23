// Copyright (c) LibreDsc.
// Licensed under the MIT License.

/**
 * The `dsc.*` settings and the files they apply to. This module has no dependency on the `vscode`
 * API: the extension and the language server both read their settings through it.
 */

/** File names Microsoft DSC tooling recognises as configuration documents. */
export const DSC_FILE_PATTERN = /\.dsc(\.config)?\.(ya?ml|json)$/i;

export const DSC_LANGUAGE_IDS: readonly string[] = ['yaml', 'json', 'jsonc'];

const FILE_EXTENSIONS: Record<string, string[]> = { yaml: ['yaml', 'yml'], json: ['json'], jsonc: ['json'] };

/**
 * The files of {@link DSC_FILE_PATTERN} as glob patterns, per language. A glob tells upper case
 * from lower case and the file pattern doesn't, so every letter is written both ways.
 */
export function documentGlobs(): { language: string; pattern: string }[] {
    const anyCase = (text: string): string => text.replace(/[a-z]/gi, letter => `[${letter.toLowerCase()}${letter.toUpperCase()}]`);
    return Object.entries(FILE_EXTENSIONS).flatMap(([language, extensions]) =>
        extensions.flatMap(extension =>
            ['.dsc', '.dsc.config'].map(stem => ({ language, pattern: `**/*${anyCase(`${stem}.${extension}`)}` }))));
}

export function isJsonLanguage(languageId: string): boolean {
    return languageId === 'json' || languageId === 'jsonc';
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

export const DEFAULT_SETTINGS: Readonly<Settings> = {
    dscPath: undefined,
    useMcp: true,
    adaptedResources: true,
    validate: true,
    codeLens: true,
    semanticHighlighting: true,
    parseExpressions: true,
    hoverValues: true,
    traceLevel: 'warn',
};

/**
 * Builds the settings from a lookup by key, where a key is the name of a setting without the
 * `dsc.` prefix (`discovery.useMcp`). Missing or mistyped values fall back to the defaults.
 */
export function readSettings(get: (key: string) => unknown): Settings {
    const flag = (key: string, fallback: boolean): boolean => {
        const value = get(key);
        return typeof value === 'boolean' ? value : fallback;
    };
    const text = (key: string): string | undefined => {
        const value = get(key);
        return typeof value === 'string' && value.length > 0 ? value : undefined;
    };
    return {
        dscPath: text('path'),
        useMcp: flag('discovery.useMcp', DEFAULT_SETTINGS.useMcp),
        adaptedResources: flag('discovery.adaptedResources', DEFAULT_SETTINGS.adaptedResources),
        validate: flag('validation.enabled', DEFAULT_SETTINGS.validate),
        codeLens: flag('codeLens.enabled', DEFAULT_SETTINGS.codeLens),
        semanticHighlighting: flag('semanticHighlighting.enabled', DEFAULT_SETTINGS.semanticHighlighting),
        parseExpressions: flag('server.parseExpressions', DEFAULT_SETTINGS.parseExpressions),
        hoverValues: flag('hover.showValues', DEFAULT_SETTINGS.hoverValues),
        traceLevel: text('run.traceLevel') ?? DEFAULT_SETTINGS.traceLevel,
    };
}

function isSection(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The `dsc` section out of what a client sent as its settings. Clients differ in what they send:
 * the section itself, or everything they have with the section under `dsc`. Undefined when it is neither.
 */
export function dscSection(value: unknown): Record<string, unknown> | undefined {
    if (!isSection(value)) {
        return undefined;
    }
    return isSection(value.dsc) ? value.dsc : value;
}

/**
 * The `dsc` section out of settings a client sent without being asked for that section. They can be
 * about any server the client talks to, so only what is under `dsc` counts. Undefined when there is none.
 */
export function pushedDscSection(value: unknown): Record<string, unknown> | undefined {
    return isSection(value) && isSection(value.dsc) ? value.dsc : undefined;
}

/**
 * Lays one settings section over another: what `over` sets wins, what it leaves out (or sets to
 * null, which is how a client says "not set") stays as it is in `base`.
 */
export function mergeSections(base: Record<string, unknown> | undefined, over: Record<string, unknown> | undefined): Record<string, unknown> {
    const merged: Record<string, unknown> = { ...base };
    for (const [key, value] of Object.entries(over ?? {})) {
        if (value === null || value === undefined) {
            continue;
        }
        const current = merged[key];
        merged[key] = isSection(value) && isSection(current) ? mergeSections(current, value) : value;
    }
    return merged;
}

/** Builds the settings from the `dsc` section as a nested object, the form a language client sends it in. */
export function settingsFromObject(section: unknown): Settings {
    return readSettings(key => {
        let value: unknown = section;
        for (const part of key.split('.')) {
            if (typeof value !== 'object' || value === null || Array.isArray(value)) {
                return undefined;
            }
            value = (value as Record<string, unknown>)[part];
        }
        return value;
    });
}
