// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import bundledConfigSchema from '../data/configSchema.json';
import { bundledFunctions, normalizeFunction } from '../data/functions';
import type { RefreshOptions, RegistryOptions, RegistryState, RegistryStatus, ResourceRegistry as NodeRegistry } from '../discovery/resourceRegistry';
import { DscFunction, DscKnowledge, JsonSchema, Log, ResourceInfo, isAdapterKind } from '../types';

export type { RefreshOptions, RegistryOptions, RegistryState, RegistryStatus };

/** The worker itself, for `fetch` and the address the worker was loaded from. */
declare const self: any;

/** What `scripts/capture-playground-snapshot.js` writes: what dsc knew on the computer it ran on. */
export interface Snapshot {
    dscVersion?: string;
    /** Resources by lower-cased type name, each with its schema. */
    resources: Record<string, ResourceInfo>;
    /** Function definitions as printed by `dsc function list`. */
    functions?: unknown[];
    configSchema?: JsonSchema;
}

/** The file with the snapshot, next to the worker. */
const SNAPSHOT_FILE = 'snapshot.json';

/** The public part of the registry that asks dsc; this one has to offer the same. */
type RegistrySurface = Pick<NodeRegistry,
    | 'getConfigSchema' | 'getResource' | 'getResources' | 'getAdapters' | 'getFunctions' | 'isReady'
    | 'onDidChange' | 'getStatus' | 'getWatchDirectories' | 'start' | 'refresh' | 'clearCache'
    | 'invalidateDirectory' | 'dispose' | 'ensureSchema' | 'settle' | 'probe'>;

/**
 * What the server knows about dsc when there is no dsc: the resources, functions and document
 * schema of a snapshot. It stands in for the resource registry, and nothing in it ever changes
 * after the snapshot is read.
 */
export class ResourceRegistry implements DscKnowledge, RegistrySurface {
    private resources = new Map<string, ResourceInfo>();
    private functions: DscFunction[] = bundledFunctions();
    private configSchema: JsonSchema = bundledConfigSchema as unknown as JsonSchema;
    private state: RegistryState = 'idle';
    private dscVersion: string | undefined;
    private lastRefresh: Date | undefined;
    private lastError: string | undefined;
    private loading: Promise<void> | undefined;
    private readonly listeners = new Set<() => void>();

    constructor(private readonly log: Log) {}

    getConfigSchema(): JsonSchema {
        return this.configSchema;
    }

    getResource(type: string): ResourceInfo | undefined {
        return this.resources.get(type.toLowerCase());
    }

    getResources(): ResourceInfo[] {
        return [...this.resources.values()];
    }

    getAdapters(): ResourceInfo[] {
        return this.getResources().filter(resource => isAdapterKind(resource.kind));
    }

    getFunctions(): DscFunction[] {
        return this.functions;
    }

    getDscVersion(): string | undefined {
        return this.dscVersion;
    }

    /** True once the snapshot is read: from then on a type that is not in it is unknown. */
    isReady(): boolean {
        return this.state === 'ready';
    }

    onDidChange(listener: () => void): { dispose(): void } {
        this.listeners.add(listener);
        return { dispose: () => this.listeners.delete(listener) };
    }

    private emit(): void {
        for (const listener of [...this.listeners]) {
            try {
                listener();
            } catch (error) {
                this.log.error('A registry listener failed', error);
            }
        }
    }

    getStatus(): RegistryStatus {
        return {
            state: this.state,
            dscVersion: this.dscVersion,
            canResolve: false,
            resourceCount: this.resources.size,
            adaptedCount: 0,
            functionCount: this.functions.length,
            lastRefresh: this.lastRefresh,
            error: this.lastError,
            activity: this.state === 'loading' ? 'Reading the snapshot of resources' : undefined,
        };
    }

    getWatchDirectories(): string[] {
        return [];
    }

    start(): void {
        void this.refresh();
    }

    /** Reads the snapshot, once. */
    refresh(_options: RefreshOptions = {}): Promise<void> {
        this.loading ??= this.load();
        return this.loading;
    }

    private async load(): Promise<void> {
        this.state = 'loading';
        this.emit();
        try {
            const response = await self.fetch(new URL(SNAPSHOT_FILE, self.location.href).toString());
            if (!response.ok) {
                throw new Error(`${SNAPSHOT_FILE}: ${response.status} ${response.statusText}`);
            }
            const snapshot = await response.json() as Snapshot;
            this.resources = new Map(Object.entries(snapshot.resources ?? {}).map(([type, resource]) => [type.toLowerCase(), resource]));
            this.dscVersion = snapshot.dscVersion;
            const functions = (snapshot.functions ?? []).map(normalizeFunction).filter((fn): fn is DscFunction => !!fn);
            if (functions.length > 0) {
                this.functions = functions;
            }
            if (snapshot.configSchema) {
                this.configSchema = snapshot.configSchema;
            }
            this.state = 'ready';
            this.lastRefresh = new Date();
            this.log.info(`Read ${this.resources.size} resource(s) from the snapshot of dsc ${this.dscVersion ?? '(unknown version)'}`);
        } catch (error) {
            // The functions and the document schema that come with the server still work.
            this.state = 'error';
            this.lastError = error instanceof Error ? error.message : String(error);
            this.log.error('The snapshot of resources could not be read', error);
        }
        this.emit();
    }

    clearCache(): Promise<void> {
        return this.refresh();
    }

    invalidateDirectory(_directory: string): void {
        // There are no directories.
    }

    dispose(): void {
        this.listeners.clear();
    }

    /** Every resource of the snapshot has its schema, or never will. */
    ensureSchema(_type: string): Promise<void> {
        return this.refresh();
    }

    settle(_types: string[]): Promise<void> {
        return this.refresh();
    }

    probe(_type: string): Promise<boolean> {
        return Promise.resolve(false);
    }
}
