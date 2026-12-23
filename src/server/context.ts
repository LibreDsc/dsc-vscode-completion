// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import { Connection, Range, TextDocuments } from 'vscode-languageserver';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { URI } from 'vscode-uri';
import { DscLocator } from '../discovery/dscLocator';
import { ExpressionEvaluator } from '../discovery/expressionEvaluator';
import { DscMcpBridge } from '../discovery/mcpBridge';
import { ResourceRegistry } from '../discovery/resourceRegistry';
import { SecurityContextProbe } from '../discovery/securityContext';
import { SCHEMA_SEARCH_LENGTH, documentFormat, isConfigurationDocument } from '../language/documentKind';
import { DscInitializationOptions } from '../protocol';
import { Settings } from '../settings';
import { Log, OffsetRange } from '../types';
import { ClientFeatures } from './clientFeatures';

/** What every feature of the server works with. */
export interface ServerContext {
    readonly connection: Connection;
    readonly documents: TextDocuments<TextDocument>;
    readonly log: Log;
    readonly registry: ResourceRegistry;
    readonly locator: DscLocator;
    readonly bridge: DscMcpBridge;
    readonly securityContext: SecurityContextProbe;
    readonly evaluator: ExpressionEvaluator;
    /** The settings as they are now. */
    settings(): Settings;
    /** What the client passed when it started the server. */
    options(): DscInitializationOptions;
    /** What the client said it can do. */
    features(): ClientFeatures;
    /** Resolves once the settings have been read for the first time. */
    ready(): Promise<void>;
    /** Starts resource discovery, the first time it is called. */
    ensureStarted(): void;
}

/** The path in the address of a document, which is what tells its name and extension. */
function pathOf(uri: string): string {
    try {
        return URI.parse(uri).path;
    } catch {
        return uri;
    }
}

/**
 * Whether a document is a DSC configuration document. The server decides this itself, from the
 * name of the file and from the `$schema` the document starts with: a client may tell it about
 * every YAML and JSON file, and it has nothing to say about the others.
 */
export function isDscTextDocument(document: TextDocument): boolean {
    return isConfigurationDocument(pathOf(document.uri), document.languageId, () =>
        document.getText({ start: { line: 0, character: 0 }, end: document.positionAt(SCHEMA_SEARCH_LENGTH) }));
}

export function isJsonTextDocument(document: TextDocument): boolean {
    return documentFormat(pathOf(document.uri), document.languageId) === 'json';
}

export function toRange(document: TextDocument, range: OffsetRange): Range {
    return { start: document.positionAt(range.start), end: document.positionAt(range.end) };
}

/** The path of a document that is a file on this computer; undefined for anything else. */
export function localFilePath(uri: string): string | undefined {
    try {
        const parsed = URI.parse(uri);
        return parsed.scheme === 'file' ? parsed.fsPath : undefined;
    } catch {
        return undefined;
    }
}

/** A name for a document in log messages. */
export function displayName(uri: string): string {
    return localFilePath(uri) ?? uri;
}
