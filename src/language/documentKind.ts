// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import { DSC_FILE_PATTERN, isJsonLanguage } from '../settings';

export type DocumentFormat = 'yaml' | 'json';

/**
 * How much of a document is looked at to find its `$schema`. It is one of the first properties
 * when it is there, and the whole document is not read on every question about it.
 */
export const SCHEMA_SEARCH_LENGTH = 4096;

/** The first `$schema` property in a piece of YAML or JSON, with its value. */
const SCHEMA_PROPERTY = /(?:^|[\s{,])["']?\$schema["']?\s*:\s*(?:"([^"]*)"|'([^']*)'|([^\s"',}#]+))/;

/**
 * The addresses Microsoft DSC publishes the schema of a configuration document at: the short
 * `aka.ms` ones and the files in its repository, for every version and in every flavour (plain,
 * bundled, for VS Code). Other DSC schemas, such as the one of a resource manifest, end differently.
 */
const CONFIG_SCHEMA_URI = /^https?:\/\/(?:aka\.ms\/dsc\/schemas|raw\.githubusercontent\.com\/PowerShell\/DSC\/[^/]+\/schemas)\/(?:[^/?#]+\/)+config\/document(?:\.vscode)?\.json$/i;

/**
 * Whether a document is YAML or JSON. What the client says about its language counts first; a
 * client that says nothing useful (every editor names languages its own way) leaves the file name.
 * Undefined for a document that is neither.
 */
export function documentFormat(filePath: string, languageId: string | undefined): DocumentFormat | undefined {
    const language = languageId?.toLowerCase() ?? '';
    if (isJsonLanguage(language)) {
        return 'json';
    }
    if (language === 'yaml') {
        return 'yaml';
    }
    if (/\.jsonc?$/i.test(filePath)) {
        return 'json';
    }
    if (/\.ya?ml$/i.test(filePath)) {
        return 'yaml';
    }
    return undefined;
}

/** The `$schema` a document starts with, if it has one. */
export function schemaOf(text: string): string | undefined {
    const match = SCHEMA_PROPERTY.exec(text.length > SCHEMA_SEARCH_LENGTH ? text.slice(0, SCHEMA_SEARCH_LENGTH) : text);
    return match ? match[1] ?? match[2] ?? match[3] : undefined;
}

/** True for the address of the schema of a DSC configuration document. */
export function isConfigurationSchema(schema: string | undefined): boolean {
    return schema !== undefined && CONFIG_SCHEMA_URI.test(schema.trim());
}

/**
 * Whether a document is a DSC configuration document. An editor that knows no better tells the
 * language server about every YAML and JSON file, so the server has to tell them apart itself:
 *
 * - by the file name, for the names DSC tooling uses (`*.dsc.yaml`, `*.dsc.config.json`, …);
 * - otherwise by the `$schema` the document starts with, when that is the schema of a
 *   configuration document.
 *
 * @param filePath The path or the name of the file; only how it ends matters.
 * @param text The start of the document, read only when the file name doesn't settle it.
 */
export function isConfigurationDocument(filePath: string, languageId: string | undefined, text: () => string): boolean {
    if (documentFormat(filePath, languageId) === undefined) {
        return false;
    }
    return DSC_FILE_PATTERN.test(filePath) || isConfigurationSchema(schemaOf(text()));
}
