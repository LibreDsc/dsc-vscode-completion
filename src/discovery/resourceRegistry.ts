// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import bundledConfigSchema from '../data/configSchema.json';
import { bundledFunctions, bundledFunctionsSource, normalizeFunction } from '../data/functions';
import { getSubschema, listProperties } from '../schemaUtils';
import { DscFunction, DscKnowledge, JsonSchema, Log, ResourceInfo, isAdapterKind } from '../types';
import { DscCli } from './dscCli';
import { DscLocator } from './dscLocator';
import { DscMcpBridge } from './mcpBridge';
import { adapterForPsCache, adaptersToQuery, newestPerType, psAdapterCacheToResources, toResourceInfo } from './parsers';
import { AdapterQueryState, PersistentCache } from './persistentCache';

/** How long an adapter's resource list is trusted before it is asked again in the background. */
const ADAPTER_REQUERY_MS = 24 * 60 * 60 * 1000;
const SCHEMA_CONCURRENCY = 4;
const PS_CACHE_FILES = ['PSAdapterCache.json', 'WindowsPSAdapterCache.json'];

export type RegistryState = 'idle' | 'loading' | 'ready' | 'notFound' | 'error';

export interface RegistryOptions {
    /** Use the MCP server built into dsc to fetch schemas in bulk. */
    useMcp: boolean;
    /** Ask adapters (PowerShell, WMI, ...) for the resources they provide. */
    adaptedResources: boolean;
}

export interface RegistryStatus {
    state: RegistryState;
    dscPath?: string;
    dscVersion?: string;
    /** This dsc has `dsc config resolve`, which works a document out without invoking resources. */
    canResolve: boolean;
    resourceCount: number;
    adaptedCount: number;
    functionCount: number;
    lastRefresh?: Date;
    error?: string;
    /** What discovery is doing right now, for the status bar. */
    activity?: string;
}

export interface RefreshOptions {
    /** Ask every adapter again and retry schemas that were unavailable, even when the lists are recent. */
    force?: boolean;
    /** Something changed on disk since the last run started (set by the manifest watcher). */
    changed?: boolean;
}

const keyOf = (type: string): string => type.toLowerCase();

function usableConfigSchema(schema: JsonSchema | undefined): schema is JsonSchema {
    return !!schema
        && !!getSubschema(schema, schema, ['resources', 0, 'type'])
        && listProperties(schema, schema).length >= 3;
}

/**
 * Everything the extension knows about the dsc installation: resources and their schemas, the
 * expression functions and the configuration document schema. The persistent cache makes it
 * available immediately; a background refresh then brings it up to date.
 */
export class ResourceRegistry implements DscKnowledge {
    private resources = new Map<string, ResourceInfo>();
    private functions: DscFunction[] = bundledFunctions();
    private rawFunctions: unknown[] | undefined;
    private configSchema: JsonSchema = bundledConfigSchema as unknown as JsonSchema;
    private liveConfigSchema: JsonSchema | undefined;
    private adapterState: Record<string, AdapterQueryState> = {};
    private state: RegistryState = 'idle';
    private activity: string | undefined;
    private coreListed = false;
    private adaptersComplete = false;
    private dscVersion: string | undefined;
    private canResolve = false;
    private lastRefresh: Date | undefined;
    private lastError: string | undefined;
    private running: Promise<void> | undefined;
    private queued: RefreshOptions | undefined;
    private disposed = false;
    /** Set when `dsc mcp` could not be started, so later refreshes go straight to the command line. */
    private mcpUnavailable = false;
    private readonly listeners = new Set<() => void>();
    private readonly pendingSchemas = new Map<string, Promise<void>>();
    private readonly probed = new Set<string>();
    private readonly bridge: DscMcpBridge;

    constructor(
        private readonly log: Log,
        private readonly locator: DscLocator,
        private readonly cli: DscCli,
        private readonly cache: PersistentCache,
        private readonly options: () => RegistryOptions,
        bridge?: DscMcpBridge,
    ) {
        this.bridge = bridge ?? new DscMcpBridge(log);
    }

    // ------------------------------------------------------------------------
    // DscKnowledge
    // ------------------------------------------------------------------------

    getConfigSchema(): JsonSchema {
        return this.configSchema;
    }

    getResource(type: string): ResourceInfo | undefined {
        return this.resources.get(keyOf(type));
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

    /** The version of the dsc that was asked last. Nothing while there is no dsc to run. */
    getDscVersion(): string | undefined {
        return this.state === 'notFound' ? undefined : this.dscVersion;
    }

    /**
     * True once the list of resources is complete enough to call a type unknown: dsc listed its
     * resources and every adapter has been asked at least once.
     */
    isReady(): boolean {
        return this.coreListed && this.adaptersComplete;
    }

    // ------------------------------------------------------------------------
    // Status and events
    // ------------------------------------------------------------------------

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
        const resources = this.getResources();
        return {
            state: this.state,
            dscPath: this.locator.find(),
            dscVersion: this.dscVersion,
            canResolve: this.canResolve,
            resourceCount: resources.length,
            adaptedCount: resources.filter(resource => !!resource.requireAdapter).length,
            functionCount: this.functions.length,
            lastRefresh: this.lastRefresh,
            error: this.lastError,
            activity: this.activity,
        };
    }

    /** Directories that hold resource manifests; changes there mean the resources changed. */
    getWatchDirectories(): string[] {
        const directories = new Set<string>();
        const root = this.locator.getRoot();
        if (root) {
            directories.add(root);
        }
        for (const resource of this.resources.values()) {
            if (resource.directory && !resource.requireAdapter) {
                directories.add(resource.directory);
            }
        }
        return [...directories].slice(0, 24);
    }

    // ------------------------------------------------------------------------
    // Lifecycle
    // ------------------------------------------------------------------------

    /** Loads the cache so completion works at once, then refreshes in the background. */
    start(): void {
        this.loadCache();
        void this.refresh();
    }

    private loadCache(): void {
        const data = this.cache.load();
        this.resources = new Map(Object.entries(data.resources));
        this.adapterState = data.adapters ?? {};
        this.dscVersion = data.dscVersion;
        this.canResolve = data.canResolve === true;
        this.applyFunctions(data.functions);
        if (usableConfigSchema(data.configSchema)) {
            this.liveConfigSchema = data.configSchema;
            this.configSchema = data.configSchema;
        }
        if (this.resources.size > 0) {
            this.coreListed = true;
            this.updateAdaptersComplete();
            this.log.info(`Loaded ${this.resources.size} resource(s) from the cache`);
        }
        this.emit();
    }

    private applyFunctions(raw: unknown[] | undefined): void {
        const functions = (raw ?? []).map(normalizeFunction).filter((fn): fn is DscFunction => !!fn);
        if (functions.length > 0) {
            this.functions = functions;
            this.rawFunctions = raw;
        }
    }

    private async saveCache(): Promise<void> {
        await this.cache.save({
            dscVersion: this.dscVersion,
            resources: Object.fromEntries(this.resources),
            functions: this.rawFunctions,
            configSchema: this.liveConfigSchema,
            canResolve: this.canResolve,
            adapters: this.adapterState,
        });
    }

    /**
     * Runs discovery and resolves when the registry is up to date. While a run is in progress, a
     * request that carries news (a forced refresh, changed manifests) schedules one more run and
     * the returned promise covers it; a plain request just waits for the run in progress.
     */
    refresh(options: RefreshOptions = {}): Promise<void> {
        if (this.disposed) {
            return Promise.resolve();
        }
        if (this.running) {
            if (options.force || options.changed) {
                this.queued = { force: this.queued?.force || options.force, changed: true };
            }
            return this.running;
        }
        this.running = this.runRefreshes(options).finally(() => {
            this.running = undefined;
        });
        return this.running;
    }

    private async runRefreshes(first: RefreshOptions): Promise<void> {
        let next: RefreshOptions | undefined = first;
        while (next && !this.disposed) {
            const current = next;
            this.queued = undefined;
            try {
                await this.doRefresh(current);
            } catch (error) {
                this.state = 'error';
                this.lastError = error instanceof Error ? error.message : String(error);
                this.log.error('Resource discovery failed', error);
            }
            this.activity = undefined;
            this.emit();
            next = this.queued;
        }
        this.queued = undefined;
    }

    /** Forgets everything and discovers again, adapters included. */
    async clearCache(): Promise<void> {
        if (this.running) {
            await this.running;
        }
        this.resources.clear();
        this.adapterState = {};
        this.probed.clear();
        this.coreListed = false;
        this.adaptersComplete = false;
        this.liveConfigSchema = undefined;
        this.rawFunctions = undefined;
        await this.cache.clear();
        this.locator.reset();
        this.emit();
        await this.refresh({ force: true });
    }

    /**
     * Drops schemas that were obtained by running a command for resources in a directory whose
     * manifests changed, so the next refresh asks for them again even if the version is the same.
     */
    invalidateDirectory(directory: string): void {
        const wanted = directory.toLowerCase();
        for (const resource of this.resources.values()) {
            if (resource.directory?.toLowerCase() === wanted && resource.source === 'command' && !resource.requireAdapter) {
                resource.schema = undefined;
                resource.schemaState = 'unknown';
            }
        }
    }

    dispose(): void {
        this.disposed = true;
        this.listeners.clear();
        void this.bridge.dispose();
    }

    // ------------------------------------------------------------------------
    // Discovery
    // ------------------------------------------------------------------------

    private setActivity(activity: string | undefined): void {
        this.activity = activity;
        this.emit();
    }

    private async doRefresh(options: RefreshOptions): Promise<void> {
        if (!this.locator.find()) {
            this.state = 'notFound';
            this.lastError = undefined;
            this.canResolve = false;
            this.emit();
            return;
        }

        this.state = 'loading';
        this.lastError = undefined;
        // Types that were looked up one by one are judged afresh against the new listing.
        this.probed.clear();
        if (options.force) {
            this.mcpUnavailable = false;
            this.bridge.reset();
        }
        this.setActivity('Listing resources');

        const [version, listed, functions, configSchema, canResolve] = await Promise.all([
            this.cli.version(),
            this.cli.listResources(),
            this.cli.listFunctions(),
            this.cli.configSchema(),
            this.cli.supportsConfigResolve(),
        ]);
        if (this.disposed) {
            return;
        }

        this.dscVersion = version ?? this.dscVersion;
        this.canResolve = canResolve;
        if (functions && functions.length > 0) {
            this.functions = functions;
            // Keep what was parsed; `Infinity` survives the JSON round trip as "no upper bound".
            this.rawFunctions = functions.map(fn => ({ ...fn, maxArgs: Number.isFinite(fn.maxArgs) ? fn.maxArgs : null }));
        } else if (!this.rawFunctions) {
            this.functions = bundledFunctions();
            this.log.debug(`This dsc has no \`function list\` command; using the function list bundled from ${bundledFunctionsSource}`);
        }
        if (usableConfigSchema(configSchema)) {
            this.liveConfigSchema = configSchema;
            this.configSchema = configSchema;
        } else {
            this.liveConfigSchema = undefined;
            this.configSchema = bundledConfigSchema as unknown as JsonSchema;
            this.log.debug('Using the bundled configuration document schema');
        }

        if (!listed) {
            this.state = 'error';
            this.lastError = 'dsc resource list failed. See the Microsoft DSC log for details.';
            this.emit();
            return;
        }

        const next = new Map<string, ResourceInfo>();
        const needSchema: ResourceInfo[] = [];
        const infos = listed.map(raw => toResourceInfo(raw)).filter((info): info is ResourceInfo => !!info);
        for (const info of newestPerType(infos)) {
            const previous = this.resources.get(keyOf(info.type));
            if (info.schemaState !== 'loaded') {
                const unchanged = !!previous && previous.version === info.version && !previous.requireAdapter;
                if (unchanged && previous?.schemaState === 'loaded' && previous.schema) {
                    info.schema = previous.schema;
                    info.schemaState = 'loaded';
                } else if (unchanged && previous?.schemaState === 'unavailable' && !options.force) {
                    // The same version had no schema last time; don't ask on every start.
                    info.schemaState = 'unavailable';
                } else {
                    needSchema.push(info);
                }
            }
            next.set(keyOf(info.type), info);
        }
        // Adapted resources are not part of this listing; keep what is known until their adapter is asked.
        const adapterTypes = new Set([...next.values()].filter(resource => isAdapterKind(resource.kind)).map(resource => keyOf(resource.type)));
        for (const [key, previous] of this.resources) {
            if (!next.has(key) && previous.requireAdapter && adapterTypes.has(keyOf(previous.requireAdapter))) {
                next.set(key, previous);
            }
        }
        this.resources = next;
        this.coreListed = true;
        this.updateAdaptersComplete();
        this.log.info(`dsc ${this.dscVersion ?? ''} lists ${listed.length} resource(s)`);
        this.emit();

        if (needSchema.length > 0) {
            this.setActivity(`Reading ${needSchema.length} resource schema(s)`);
            await this.fetchSchemas(needSchema);
            if (this.disposed) {
                return;
            }
            this.emit();
        }
        await this.saveCache();

        await this.refreshAdapted(options.force === true);
        if (this.disposed) {
            return;
        }

        this.state = 'ready';
        this.lastRefresh = new Date();
        await this.saveCache();
    }

    private updateAdaptersComplete(): void {
        if (!this.options().adaptedResources) {
            this.adaptersComplete = false;
            return;
        }
        this.adaptersComplete = adaptersToQuery(this.getResources()).every(adapter => !!this.adapterState[keyOf(adapter.type)]);
    }

    private async fetchSchemas(resources: ResourceInfo[]): Promise<void> {
        let remaining = resources;

        const dscPath = this.locator.find();
        if (this.options().useMcp && !this.mcpUnavailable && dscPath && resources.length >= 3) {
            try {
                await this.bridge.connect(dscPath);
                const failed: ResourceInfo[] = [];
                await this.inParallel(resources, async resource => {
                    const detail = await this.bridge.showResource(resource.type);
                    if (detail?.schema && typeof detail.schema === 'object') {
                        resource.schema = detail.schema;
                        resource.schemaState = 'loaded';
                    } else if (detail) {
                        resource.schemaState = 'unavailable';
                    } else {
                        failed.push(resource);
                    }
                });
                remaining = failed;
            } catch (error) {
                this.mcpUnavailable = true;
                this.log.info(`The DSC server is not available (${error instanceof Error ? error.message : String(error)}); using the command line`);
            }
        }

        await this.inParallel(remaining, async resource => {
            const schema = await this.cli.resourceSchema(resource.type);
            if (schema) {
                resource.schema = schema;
                resource.schemaState = 'loaded';
            } else {
                resource.schemaState = 'unavailable';
            }
        });
    }

    private async inParallel<T>(items: T[], work: (item: T) => Promise<void>): Promise<void> {
        let index = 0;
        const worker = async (): Promise<void> => {
            while (index < items.length && !this.disposed) {
                const item = items[index++];
                try {
                    await work(item);
                } catch (error) {
                    this.log.debug(`Discovery step failed: ${error instanceof Error ? error.message : String(error)}`);
                }
            }
        };
        await Promise.all(Array.from({ length: Math.min(SCHEMA_CONCURRENCY, items.length) }, worker));
    }

    private async refreshAdapted(force: boolean): Promise<void> {
        if (!this.options().adaptedResources) {
            this.adaptersComplete = false;
            return;
        }
        const adapters = adaptersToQuery(this.getResources());

        // The PowerShell adapters keep their own cache; reading it costs nothing and gives property names.
        for (const fileName of PS_CACHE_FILES) {
            const content = this.cache.readSibling(fileName);
            if (!content) {
                continue;
            }
            const owner = adapterForPsCache(fileName, adapters);
            if (!owner) {
                continue;
            }
            let added = 0;
            for (const resource of psAdapterCacheToResources(content, owner.type)) {
                const existing = this.resources.get(keyOf(resource.type));
                if (!existing) {
                    this.resources.set(keyOf(resource.type), resource);
                    added++;
                } else if (!existing.schema && resource.schema && existing.requireAdapter) {
                    existing.schema = resource.schema;
                }
            }
            if (added > 0) {
                this.log.debug(`Added ${added} resource(s) from ${fileName}`);
            }
        }
        this.emit();

        for (const adapter of adapters) {
            const key = keyOf(adapter.type);
            const known = this.adapterState[key];
            const recent = !!known && known.version === adapter.version && Date.now() - Date.parse(known.queriedAt) < ADAPTER_REQUERY_MS;
            if (recent && !force) {
                continue;
            }

            this.setActivity(`Asking ${adapter.type} for its resources`);
            const started = Date.now();
            const listed = await this.cli.listResources(adapter.type, 180000);
            if (this.disposed) {
                return;
            }
            if (!listed) {
                this.log.warn(`Could not list the resources of ${adapter.type}; keeping what was known`);
                continue;
            }

            const seen = new Set<string>();
            const infos = listed
                .map(raw => toResourceInfo(raw, adapter.type))
                .filter((info): info is ResourceInfo => !!info && !isAdapterKind(info.kind));
            for (const info of newestPerType(infos)) {
                const resourceKey = keyOf(info.type);
                const previous = this.resources.get(resourceKey);
                if (previous && !previous.requireAdapter) {
                    // A resource dsc can invoke directly wins over an adapted one of the same type.
                    continue;
                }
                if (info.schemaState !== 'loaded' && previous?.schema) {
                    const sameVersion = previous.version === info.version;
                    if (previous.schemaState === 'loaded' && sameVersion) {
                        info.schema = previous.schema;
                        info.schemaState = 'loaded';
                    } else if (!info.schema) {
                        info.schema = previous.schema;
                    }
                }
                this.resources.set(resourceKey, info);
                seen.add(resourceKey);
            }
            // Resources this adapter listed before but no longer does are gone.
            for (const [resourceKey, resource] of this.resources) {
                if (resource.source === 'adapter' && resource.requireAdapter && keyOf(resource.requireAdapter) === key && !seen.has(resourceKey)) {
                    this.resources.delete(resourceKey);
                }
            }
            this.adapterState[key] = { version: adapter.version, queriedAt: new Date().toISOString() };
            this.log.info(`${adapter.type} provides ${seen.size} resource(s) (${Date.now() - started} ms)`);
            this.updateAdaptersComplete();
            this.emit();
        }
        this.updateAdaptersComplete();
    }

    // ------------------------------------------------------------------------
    // On-demand lookups
    // ------------------------------------------------------------------------

    /**
     * Fetches the schema of a resource that was listed without one (typically an adapted
     * resource). Resolves when the attempt is over, whether or not a schema was found.
     */
    ensureSchema(type: string): Promise<void> {
        const resource = this.getResource(type);
        if (!resource || resource.schemaState !== 'unknown') {
            return Promise.resolve();
        }
        const key = keyOf(type);
        let pending = this.pendingSchemas.get(key);
        if (!pending) {
            pending = (async () => {
                const schema = await this.cli.resourceSchema(resource.type);
                if (schema) {
                    resource.schema = schema;
                    resource.schemaState = 'loaded';
                } else {
                    // Keep whatever property names are known and stop asking for this session.
                    resource.schemaState = 'unavailable';
                }
                this.pendingSchemas.delete(key);
                this.emit();
                void this.saveCache();
            })();
            this.pendingSchemas.set(key, pending);
        }
        return pending;
    }

    /**
     * Resolves once the registry knows what it can find out soon about these types: dsc has listed
     * its resources, when that is under way, and the schema of every type that was listed without
     * one has been asked for. It does not wait for the adapters, which can take minutes; a type
     * that only an adapter knows is there once its adapter has answered.
     */
    async settle(types: string[]): Promise<void> {
        const running = this.running;
        if (running && !this.coreListed) {
            let subscription: { dispose(): void } | undefined;
            const listed = new Promise<void>(resolve => {
                subscription = this.onDidChange(() => {
                    if (this.coreListed || this.state !== 'loading') {
                        resolve();
                    }
                });
            });
            // The run ends without a listing when dsc can't be found or fails.
            await Promise.race([listed, running]);
            subscription?.dispose();
        }
        await Promise.all(types.map(type => this.getResource(type) ? this.ensureSchema(type) : this.probe(type)));
    }

    /**
     * Asks dsc about a type the registry doesn't know, once per session. This catches resources
     * that were installed after the adapters were last asked.
     */
    async probe(type: string): Promise<boolean> {
        const key = keyOf(type);
        if (this.resources.has(key)) {
            return true;
        }
        // While discovery runs the type may simply not have been listed yet; the caller asks again afterwards.
        if (this.running || this.probed.has(key) || !this.coreListed || !this.locator.find() || !/^[\w.-]+\/[\w.-]+$/.test(type)) {
            return false;
        }
        this.probed.add(key);
        const schema = await this.cli.resourceSchema(type);
        if (!schema || this.resources.has(key)) {
            return this.resources.has(key);
        }
        this.resources.set(key, { type, kind: 'resource', source: 'command', schema, schemaState: 'loaded' });
        this.log.info(`Found ${type}, which was not in the last resource listing`);
        this.emit();
        return true;
    }
}
