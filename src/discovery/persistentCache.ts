// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { JsonSchema, Log, ResourceInfo } from '../types';

export interface AdapterQueryState {
    version?: string;
    queriedAt: string;
}

export interface CacheData {
    version: number;
    dscVersion?: string;
    lastUpdated: string;
    /** Resources by lower-cased type name. */
    resources: Record<string, ResourceInfo>;
    /** Raw function definitions as printed by `dsc function list`. */
    functions?: unknown[];
    configSchema?: JsonSchema;
    /** Whether dsc had the public `dsc config resolve` command when it was last asked. */
    canResolve?: boolean;
    /** When each adapter was last asked for its resources, by lower-cased type name. */
    adapters: Record<string, AdapterQueryState>;
}

const CACHE_VERSION = 2;

export function defaultCacheDirectory(): string | undefined {
    if (process.platform === 'win32') {
        return process.env.LocalAppData ? path.join(process.env.LocalAppData, 'dsc') : undefined;
    }
    const home = process.env.HOME || os.homedir();
    return home ? path.join(home, '.dsc') : undefined;
}

/** Keeps what discovery found between sessions so the extension is useful right after start. */
export class PersistentCache {
    constructor(
        private readonly log: Log,
        private readonly filePath: string | undefined,
    ) {}

    static empty(): CacheData {
        return { version: CACHE_VERSION, lastUpdated: new Date().toISOString(), resources: {}, adapters: {} };
    }

    load(): CacheData {
        if (!this.filePath) {
            return PersistentCache.empty();
        }
        try {
            if (!fs.existsSync(this.filePath)) {
                this.log.debug('No persistent cache found, starting fresh');
                return PersistentCache.empty();
            }
            const loaded = JSON.parse(fs.readFileSync(this.filePath, 'utf-8')) as CacheData;
            if (loaded.version !== CACHE_VERSION || typeof loaded.resources !== 'object' || loaded.resources === null) {
                this.log.debug('The persistent cache has another format, starting fresh');
                return PersistentCache.empty();
            }
            loaded.adapters = loaded.adapters ?? {};
            this.log.debug(`Loaded persistent cache with ${Object.keys(loaded.resources).length} resource(s)`);
            return loaded;
        } catch (error) {
            this.log.warn(`Failed to load the persistent cache: ${error instanceof Error ? error.message : String(error)}`);
            return PersistentCache.empty();
        }
    }

    async save(data: Omit<CacheData, 'version' | 'lastUpdated'>): Promise<void> {
        if (!this.filePath) {
            return;
        }
        try {
            await fs.promises.mkdir(path.dirname(this.filePath), { recursive: true });
            const content: CacheData = { version: CACHE_VERSION, lastUpdated: new Date().toISOString(), ...data };
            await fs.promises.writeFile(this.filePath, JSON.stringify(content), 'utf-8');
            this.log.trace('Persistent cache saved');
        } catch (error) {
            this.log.error('Failed to save the persistent cache', error);
        }
    }

    async clear(): Promise<void> {
        await this.save({ resources: {}, adapters: {} });
    }

    /** Reads one of the PowerShell adapter cache files that live next to the extension's cache. */
    readSibling(fileName: string): unknown {
        if (!this.filePath) {
            return undefined;
        }
        const filePath = path.join(path.dirname(this.filePath), fileName);
        try {
            if (!fs.existsSync(filePath)) {
                return undefined;
            }
            // Windows PowerShell writes the file with a byte order mark.
            return JSON.parse(fs.readFileSync(filePath, 'utf-8').replace(/^\uFEFF/, ''));
        } catch (error) {
            this.log.debug(`Could not read ${fileName}: ${error instanceof Error ? error.message : String(error)}`);
            return undefined;
        }
    }
}
