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
