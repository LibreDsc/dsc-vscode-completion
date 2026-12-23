// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import { ClientCapabilities, Connection, Range, TextDocuments } from 'vscode-languageserver';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { URI } from 'vscode-uri';
import { DscLocator } from '../discovery/dscLocator';
import { ExpressionEvaluator } from '../discovery/expressionEvaluator';
import { DscMcpBridge } from '../discovery/mcpBridge';
import { ResourceRegistry } from '../discovery/resourceRegistry';
import { SecurityContextProbe } from '../discovery/securityContext';
import { DscInitializationOptions } from '../protocol';
import { DSC_FILE_PATTERN, DSC_LANGUAGE_IDS, Settings, isJsonLanguage } from '../settings';
import { Log, OffsetRange } from '../types';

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
    capabilities(): ClientCapabilities;
    /** Resolves once the settings have been read for the first time. */
    ready(): Promise<void>;
    /** Starts resource discovery, the first time it is called. */
    ensureStarted(): void;
}

export function isDscTextDocument(document: TextDocument): boolean {
    if (!DSC_LANGUAGE_IDS.includes(document.languageId)) {
        return false;
    }
    try {
        return DSC_FILE_PATTERN.test(URI.parse(document.uri).path);
    } catch {
        return false;
    }
}

export function isJsonTextDocument(document: TextDocument): boolean {
    return isJsonLanguage(document.languageId);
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
