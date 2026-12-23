// Copyright (c) LibreDsc.
// Licensed under the MIT License.

/**
 * What takes the place, in a browser, of the parts of the server that start `dsc` or work with
 * files. The build of the browser server (`scripts/build-playground.js`) hands these out wherever
 * the server asks for the real ones, so the server itself is the same code in both places.
 *
 * Each of them does nothing, and says so in the way the server already understands: there is no
 * `dsc` to be found, so no expression is sent to it and no value is worked out; there is no folder
 * a document is in, so nothing is included and nothing is watched.
 */

import type { DscCli as NodeCli } from '../discovery/dscCli';
import type { DscLocator as NodeLocator } from '../discovery/dscLocator';
import type { ExpressionEvaluator as NodeEvaluator } from '../discovery/expressionEvaluator';
import type { DscMcpBridge as NodeBridge } from '../discovery/mcpBridge';
import type { CacheData, PersistentCache as NodeCache } from '../discovery/persistentCache';
import type { SecurityContextProbe as NodeProbe } from '../discovery/securityContext';
import type { SecurityHost } from '../language/securityContext';
import type { IncludeWatcher as NodeIncludeWatcher } from '../server/includeWatcher';
import type { ManifestWatcher as NodeManifestWatcher } from '../server/manifestWatcher';
import type { ExpressionParseResult } from '../types';

// discovery/dscLocator

export class DscLocator implements Pick<NodeLocator, 'find' | 'reset' | 'getRoot'> {
    find(): string | undefined {
        return undefined;
    }

    getRoot(): string | undefined {
        return undefined;
    }

    reset(): void {
        // Nothing was looked up.
    }
}

// discovery/dscCli

export class DscCli implements Pick<NodeCli, 'dispose'> {
    dispose(): Promise<void> {
        return Promise.resolve();
    }
}

// discovery/mcpBridge

export class DscMcpBridge implements Pick<NodeBridge, 'onDidConnect' | 'isParseExpressionUnsupported' | 'reset' | 'disconnect'> {
    onDidConnect(_listener: () => void): { dispose(): void } {
        return { dispose: () => undefined };
    }

    isParseExpressionUnsupported(_dscPath: string): boolean {
        return true;
    }

    /** Never asked: it takes the path of dsc, and there is none. */
    parseExpressions(): Promise<ReadonlyMap<string, ExpressionParseResult>> {
        return Promise.resolve(new Map());
    }

    reset(): void {
        // Nothing is connected.
    }

    disconnect(): Promise<void> {
        return Promise.resolve();
    }
}

// discovery/expressionEvaluator

export class ExpressionEvaluator implements Pick<NodeEvaluator, 'describe'> {
    /** The value of an expression is worked out by dsc, so a hover shows the description only. */
    describe(): Promise<string | undefined> {
        return Promise.resolve(undefined);
    }
}

// discovery/securityContext

export class SecurityContextProbe implements Pick<NodeProbe, 'get'> {
    /** Nothing runs here, so there is no security context to compare a document with. */
    get(): Promise<SecurityHost | undefined> {
        return Promise.resolve(undefined);
    }
}

// discovery/persistentCache

export function defaultCacheDirectory(): string | undefined {
    return undefined;
}

export class PersistentCache implements Pick<NodeCache, 'load' | 'save' | 'clear' | 'readSibling'> {
    load(): CacheData {
        return { version: 0, lastUpdated: new Date(0).toISOString(), resources: {}, adapters: {} };
    }

    save(): Promise<void> {
        return Promise.resolve();
    }

    clear(): Promise<void> {
        return Promise.resolve();
    }

    readSibling(): unknown {
        return undefined;
    }
}

// server/manifestWatcher

export class ManifestWatcher implements Pick<NodeManifestWatcher, 'update' | 'dispose'> {
    update(): void {
        // No manifests on disk.
    }

    dispose(): void {
        // Nothing is watched.
    }
}

// server/includeWatcher

export class IncludeWatcher implements Pick<NodeIncludeWatcher, 'set' | 'delete' | 'dispose'> {
    set(_uri: string, _files: Map<string, boolean>): void {
        // No files to watch.
    }

    delete(_uri: string): void {
        // No files to watch.
    }

    dispose(): void {
        // Nothing is watched.
    }
}

// server/documentLinks

/** A document in a browser is in no folder, so the paths in it lead nowhere and are not checked. */
export function includeBaseDirectory(_uri: string): string | undefined {
    return undefined;
}

export function resolveIncludePath(_baseDir: string, rawPath: string): string {
    return rawPath;
}

export function isExistingIncludeFile(_filePath: string): Promise<boolean> {
    return Promise.resolve(false);
}

export function checkIncludeFiles(_baseDir: string, _rawPaths: Iterable<string>): Promise<Map<string, boolean>> {
    return Promise.resolve(new Map());
}

export function provideDocumentLinks(): Promise<never[]> {
    return Promise.resolve([]);
}

// path, which the server joins the folder of its cache with; there is no cache here.

export function join(...parts: string[]): string {
    return parts.join('/');
}
