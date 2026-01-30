/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { execFile } from 'child_process';
import { promisify } from 'util';
import * as YAML from 'yaml';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const execFileAsync = promisify(execFile);

// ============================================================================
// Logger Module
// ============================================================================

class Logger {
    private readonly outputChannel: vscode.LogOutputChannel;

    constructor(name: string) {
        this.outputChannel = vscode.window.createOutputChannel(name, { log: true });
    }

    trace(message: string): void {
        this.outputChannel.trace(message);
    }

    debug(message: string): void {
        this.outputChannel.debug(message);
    }

    info(message: string): void {
        this.outputChannel.info(message);
    }

    warn(message: string): void {
        this.outputChannel.warn(message);
    }

    error(message: string, error?: Error): void {
        if (error) {
            this.outputChannel.error(`${message}: ${error.message}`);
        } else {
            this.outputChannel.error(message);
        }
    }

    show(): void {
        this.outputChannel.show();
    }

    dispose(): void {
        this.outputChannel.dispose();
    }
}

// ============================================================================
// Types and Interfaces
// ============================================================================

interface ResourceManifest {
    type: string;
    version?: string;
    description?: string;
    schema?: {
        embedded?: JsonSchema;
        command?: {
            executable: string;
            args?: string[];
        };
    };
}

interface JsonSchema {
    $schema?: string;
    $id?: string;
    $ref?: string;
    $defs?: Record<string, JsonSchema>;
    type?: string | string[];
    properties?: Record<string, JsonSchema>;
    required?: string[];
    additionalProperties?: boolean;
    title?: string;
    description?: string;
    markdownDescription?: string;
    enum?: (string | number | boolean)[];
    items?: JsonSchema;
    oneOf?: JsonSchema[];
    anyOf?: JsonSchema[];
    allOf?: JsonSchema[];
    readOnly?: boolean;
}

interface ResourceInfo {
    type: string;
    version?: string;
    description?: string;
    kind?: string;
    schema?: JsonSchema;
    source: 'manifest' | 'command' | 'psadapter' | 'adapter';
    manifestPath?: string;
    properties: PropertyInfo[];
    requireAdapter?: string;
}

interface PropertyInfo {
    name: string;
    type?: string;
    description?: string;
    required: boolean;
    enum?: (string | number | boolean)[];
}

interface PersistentCacheData {
    version: number;
    lastUpdated: string;
    resources: Record<string, CachedResource>;
    hashes: Record<string, string>; // file path or key -> hash
}

interface CachedResource {
    type: string;
    version?: string;
    description?: string;
    kind?: string;
    source: 'manifest' | 'command' | 'psadapter' | 'adapter';
    properties: PropertyInfo[];
    hash?: string; // Hash of source data for change detection
    requireAdapter?: string;
}

interface PsAdapterCache {
    ResourceCache: PsAdapterResource[];
}

interface PsAdapterResource {
    Type: string;
    DscResourceInfo: {
        Properties: PsAdapterProperty[];
    };
}

interface PsAdapterProperty {
    Name: string;
    PropertyType: string;
    IsMandatory: boolean;
}

// ============================================================================
// PersistentCache Module
// ============================================================================

class PersistentCache {
    private static readonly CACHE_VERSION = 1;
    private readonly logger: Logger;
    private readonly cachePath: string;
    private data: PersistentCacheData;

    constructor(logger: Logger) {
        this.logger = logger;
        this.cachePath = this.getCachePath();
        this.data = this.createEmptyCache();
    }

    private getCachePath(): string {
        if (process.platform === 'win32') {
            const localAppData = process.env.LocalAppData || '';
            return path.join(localAppData, 'dsc', 'vscode-completion-cache.json');
        } else {
            const home = process.env.HOME || '';
            return path.join(home, '.dsc', 'vscode-completion-cache.json');
        }
    }

    private createEmptyCache(): PersistentCacheData {
        return {
            version: PersistentCache.CACHE_VERSION,
            lastUpdated: new Date().toISOString(),
            resources: {},
            hashes: {},
        };
    }

    load(): void {
        try {
            if (fs.existsSync(this.cachePath)) {
                const content = fs.readFileSync(this.cachePath, 'utf-8');
                const loaded = JSON.parse(content) as PersistentCacheData;

                if (loaded.version === PersistentCache.CACHE_VERSION) {
                    this.data = loaded;
                    this.logger.debug(`Loaded persistent cache with ${Object.keys(this.data.resources).length} resource(s)`);
                } else {
                    this.logger.debug('Cache version mismatch, starting fresh');
                    this.data = this.createEmptyCache();
                }
            } else {
                this.logger.debug('No persistent cache found, starting fresh');
            }
        } catch (err) {
            this.logger.warn(`Failed to load persistent cache: ${err}`);
            this.data = this.createEmptyCache();
        }
    }

    save(): void {
        try {
            const dir = path.dirname(this.cachePath);
            if (!fs.existsSync(dir)) {
                fs.mkdirSync(dir, { recursive: true });
            }

            this.data.lastUpdated = new Date().toISOString();
            fs.writeFileSync(this.cachePath, JSON.stringify(this.data, null, 2), 'utf-8');
            this.logger.debug('Persistent cache saved');
        } catch (err) {
            this.logger.error('Failed to save persistent cache', err as Error);
        }
    }

    static computeHash(content: string): string {
        return crypto.createHash('sha256').update(content).digest('hex').substring(0, 16);
    }

    static computeFileHash(filePath: string): string | undefined {
        try {
            const content = fs.readFileSync(filePath, 'utf-8');
            return PersistentCache.computeHash(content);
        } catch {
            return undefined;
        }
    }

    getStoredHash(key: string): string | undefined {
        return this.data.hashes[key];
    }

    setHash(key: string, hash: string): void {
        this.data.hashes[key] = hash;
    }

    getCachedResource(resourceType: string): CachedResource | undefined {
        return this.data.resources[resourceType];
    }

    setCachedResource(resourceType: string, resource: CachedResource): void {
        this.data.resources[resourceType] = resource;
    }

    getAllCachedResources(): CachedResource[] {
        return Object.values(this.data.resources);
    }

    hasValidCache(key: string, currentHash: string): boolean {
        const storedHash = this.getStoredHash(key);
        return storedHash === currentHash;
    }

    clearResource(resourceType: string): void {
        delete this.data.resources[resourceType];
    }

    clear(): void {
        this.data = this.createEmptyCache();
    }
}

// ============================================================================
// DscMcpBridge Module - MCP client for communicating with DSC server
// ============================================================================

interface McpResourceSummary {
    type: string;
    kind: string;
    description?: string;
    requireAdapter?: string;
}

interface McpResourceDetail {
    type: string;
    kind: string;
    version: string;
    capabilities: string[];
    description?: string;
    author?: string;
    schema?: JsonSchema;
}

interface McpListResourcesResult {
    resources: McpResourceSummary[];
}

class DscMcpBridge {
    private client: Client | null = null;
    private transport: StdioClientTransport | null = null;
    private readonly logger: Logger;
    private connected = false;
    private connecting: Promise<void> | null = null;

    constructor(logger: Logger) {
        this.logger = logger;
    }

    /**
     * Connect to the DSC MCP server. This spawns `dsc mcp` as a child process
     * and establishes a JSON-RPC connection over stdio.
     */
    async connect(dscPath: string): Promise<void> {
        // If already connected, return immediately
        if (this.connected && this.client) {
            return;
        }

        // If connection is in progress, wait for it
        if (this.connecting) {
            await this.connecting;
            return;
        }

        this.connecting = this.doConnect(dscPath);
        try {
            await this.connecting;
        } finally {
            this.connecting = null;
        }
    }

    private async doConnect(dscPath: string): Promise<void> {
        try {
            this.logger.info(`Connecting to DSC MCP server: ${dscPath} mcp`);

            // Pass full environment to the MCP process - DSC needs env vars like PSModulePath
            this.transport = new StdioClientTransport({
                command: dscPath,
                args: ['--trace-format', 'plaintext', 'mcp'],
                env: process.env as Record<string, string>,
            });

            this.client = new Client({
                name: 'vscode-dsc-completion',
                version: '1.0.0',
            }, {
                capabilities: {},
            });

            await this.client.connect(this.transport);
            this.connected = true;
            this.logger.info('Connected to DSC MCP server');
        } catch (error) {
            this.connected = false;
            this.client = null;
            this.transport = null;
            throw error;
        }
    }

    /**
     * Disconnect from the MCP server
     */
    async disconnect(): Promise<void> {
        if (this.transport) {
            try {
                await this.transport.close();
            } catch {
                // Ignore errors during disconnect
            }
        }
        this.client = null;
        this.transport = null;
        this.connected = false;
        this.logger.debug('Disconnected from DSC MCP server');
    }

    /**
     * Check if we're connected to the MCP server
     */
    isConnected(): boolean {
        return this.connected && this.client !== null;
    }

    /**
     * List all DSC resources. Optionally filter by adapter.
     */
    async listResources(adapter?: string): Promise<McpResourceSummary[]> {
        if (!this.client) {
            throw new Error('MCP client not connected');
        }

        try {
            const args: Record<string, string> = {};
            if (adapter) {
                args.adapter = adapter;
            }

            this.logger.debug(`Calling list_dsc_resources with args: ${JSON.stringify(args)}`);

            const result = await this.client.callTool({
                name: 'list_dsc_resources',
                arguments: args,
            });

            // Check for error response
            if (result.isError) {
                this.logger.error(`MCP returned error for list_dsc_resources: ${JSON.stringify(result.content)}`);
                return [];
            }

            // Try structuredContent first (MCP protocol 2024-11-05+)
            const resultAny = result as Record<string, unknown>;
            if (resultAny.structuredContent && typeof resultAny.structuredContent === 'object') {
                const structured = resultAny.structuredContent as McpListResourcesResult;
                if (structured.resources && Array.isArray(structured.resources)) {
                    this.logger.debug(`Parsed ${structured.resources.length} resources from MCP structuredContent`);
                    return structured.resources;
                }
            }

            // Fall back to text content (backwards compatibility)
            if (result.content && Array.isArray(result.content)) {
                for (const item of result.content) {
                    if (item.type === 'text' && typeof item.text === 'string') {
                        const parsed = JSON.parse(item.text) as McpListResourcesResult;
                        this.logger.debug(`Parsed ${parsed.resources?.length || 0} resources from MCP text content`);
                        return parsed.resources || [];
                    }
                }
            }

            this.logger.debug('No content found in MCP response');
            return [];
        } catch (error) {
            this.logger.error('Failed to list resources via MCP', error as Error);
            throw error;
        }
    }

    /**
     * Get detailed information about a specific resource, including its schema.
     */
    async showResource(type: string): Promise<McpResourceDetail | null> {
        if (!this.client) {
            throw new Error('MCP client not connected');
        }

        try {
            const result = await this.client.callTool({
                name: 'show_dsc_resource',
                arguments: { type },
            });

            // The result contains content array with text items
            if (result.content && Array.isArray(result.content)) {
                for (const item of result.content) {
                    if (item.type === 'text' && typeof item.text === 'string') {
                        return JSON.parse(item.text) as McpResourceDetail;
                    }
                }
            }

            return null;
        } catch (error) {
            this.logger.debug(`Failed to get resource details for ${type}: ${(error as Error).message}`);
            return null;
        }
    }

    /**
     * Disconnect from the MCP server and clean up resources.
     */
    async dispose(): Promise<void> {
        if (this.client) {
            try {
                await this.client.close();
            } catch (error) {
                this.logger.debug(`Error closing MCP client: ${(error as Error).message}`);
            }
            this.client = null;
        }

        if (this.transport) {
            try {
                await this.transport.close();
            } catch (error) {
                this.logger.debug(`Error closing MCP transport: ${(error as Error).message}`);
            }
            this.transport = null;
        }

        this.connected = false;
        this.logger.debug('Disconnected from DSC MCP server');
    }
}

// ============================================================================
// DscLocator Module
// ============================================================================

class DscLocator {
    private dscPath: string | undefined;
    private dscRoot: string | undefined;
    private readonly logger: Logger;

    constructor(logger: Logger) {
        this.logger = logger;
    }

    async findDsc(): Promise<string | undefined> {
        if (this.dscPath) {
            return this.dscPath;
        }

        const dscExecutable = process.platform === 'win32' ? 'dsc.exe' : 'dsc';

        const pathEnv = process.env.PATH || '';
        const pathSeparator = process.platform === 'win32' ? ';' : ':';
        const paths = pathEnv.split(pathSeparator);

        for (const dir of paths) {
            const candidate = path.join(dir, dscExecutable);
            if (fs.existsSync(candidate)) {
                this.dscPath = candidate;
                this.dscRoot = dir;
                this.logger.debug(`Found dsc at: ${this.dscPath}`);
                return this.dscPath;
            }
        }

        this.logger.warn('dsc executable not found in PATH');
        return undefined;
    }

    getDscRoot(): string | undefined {
        return this.dscRoot;
    }

    async findResourceManifests(): Promise<string[]> {
        const manifests: string[] = [];
        const root = this.getDscRoot();

        if (!root) {
            this.logger.warn('Cannot find resource manifests: dsc root not set');
            return manifests;
        }

        const extensions = ['.dsc.resource.json', '.dsc.resource.yaml', '.dsc.resource.yml'];

        const scanDir = (dir: string): void => {
            try {
                const entries = fs.readdirSync(dir, { withFileTypes: true });
                for (const entry of entries) {
                    const fullPath = path.join(dir, entry.name);
                    if (entry.isDirectory()) {
                        scanDir(fullPath);
                    } else if (entry.isFile()) {
                        for (const ext of extensions) {
                            if (entry.name.endsWith(ext)) {
                                manifests.push(fullPath);
                                break;
                            }
                        }
                    }
                }
            } catch (err) {
                this.logger.debug(`Could not scan directory ${dir}: ${err}`);
            }
        };

        scanDir(root);
        this.logger.debug(`Found ${manifests.length} resource manifest(s)`);
        return manifests;
    }
}

// ============================================================================
// ManifestLoader Module
// ============================================================================

class ManifestLoader {
    private readonly logger: Logger;

    constructor(logger: Logger) {
        this.logger = logger;
    }

    load(manifestPath: string): ResourceManifest | undefined {
        try {
            const content = fs.readFileSync(manifestPath, 'utf-8');
            let manifest: ResourceManifest;

            if (manifestPath.endsWith('.json')) {
                manifest = JSON.parse(content);
            } else {
                manifest = YAML.parse(content);
            }

            if (!manifest.type) {
                this.logger.warn(`Manifest missing 'type' field: ${manifestPath}`);
                return undefined;
            }

            this.logger.debug(`Loaded manifest: ${manifest.type} from ${manifestPath}`);
            return manifest;
        } catch (err) {
            this.logger.error(`Failed to load manifest: ${manifestPath}`, err as Error);
            return undefined;
        }
    }
}

// ============================================================================
// SchemaResolver Module
// ============================================================================

class SchemaResolver {
    private readonly logger: Logger;

    constructor(logger: Logger) {
        this.logger = logger;
    }

    resolveRefs(schema: JsonSchema, rootSchema?: JsonSchema): JsonSchema {
        const root = rootSchema || schema;

        if (schema.$ref) {
            const resolved = this.resolveRef(schema.$ref, root);
            if (resolved) {
                const { $ref: _$ref, ...rest } = schema;
                return { ...this.resolveRefs(resolved, root), ...rest };
            }
        }

        const result: JsonSchema = { ...schema };

        if (schema.properties) {
            result.properties = {};
            for (const [key, prop] of Object.entries(schema.properties)) {
                result.properties[key] = this.resolveRefs(prop, root);
            }
        }

        if (schema.items) {
            result.items = this.resolveRefs(schema.items, root);
        }

        if (schema.oneOf) {
            result.oneOf = schema.oneOf.map(s => this.resolveRefs(s, root));
        }

        if (schema.anyOf) {
            result.anyOf = schema.anyOf.map(s => this.resolveRefs(s, root));
        }

        if (schema.allOf) {
            result.allOf = schema.allOf.map(s => this.resolveRefs(s, root));
        }

        return result;
    }

    private resolveRef(ref: string, root: JsonSchema): JsonSchema | undefined {
        if (ref.startsWith('#/')) {
            const pointer = ref.substring(2).split('/');
            let current: unknown = root;

            for (const segment of pointer) {
                if (current && typeof current === 'object' && segment in current) {
                    current = (current as Record<string, unknown>)[segment];
                } else {
                    this.logger.warn(`Could not resolve $ref: ${ref}`);
                    return undefined;
                }
            }

            return current as JsonSchema;
        }

        this.logger.debug(`Unsupported $ref type: ${ref}`);
        return undefined;
    }
}

// ============================================================================
// SchemaCache Module
// ============================================================================

class SchemaCache {
    private readonly cache = new Map<string, { schema: JsonSchema; timestamp: number }>();
    private readonly ttlMs: number;
    private readonly logger: Logger;
    private readonly dscLocator: DscLocator;
    private readonly schemaResolver: SchemaResolver;
    private readonly pendingFetches = new Map<string, Promise<JsonSchema | undefined>>();

    constructor(logger: Logger, dscLocator: DscLocator, schemaResolver: SchemaResolver, ttlMs = 300000) {
        this.logger = logger;
        this.dscLocator = dscLocator;
        this.schemaResolver = schemaResolver;
        this.ttlMs = ttlMs;
    }

    get(resourceType: string): JsonSchema | undefined {
        const entry = this.cache.get(resourceType);
        if (entry && (Date.now() - entry.timestamp) < this.ttlMs) {
            return entry.schema;
        }
        return undefined;
    }

    set(resourceType: string, schema: JsonSchema): void {
        this.cache.set(resourceType, { schema, timestamp: Date.now() });
    }

    async fetchViaCommand(resourceType: string): Promise<JsonSchema | undefined> {
        const pending = this.pendingFetches.get(resourceType);
        if (pending) {
            return pending;
        }

        const fetchPromise = this.doFetch(resourceType);
        this.pendingFetches.set(resourceType, fetchPromise);

        try {
            return await fetchPromise;
        } finally {
            this.pendingFetches.delete(resourceType);
        }
    }

    private async doFetch(resourceType: string): Promise<JsonSchema | undefined> {
        const dscPath = await this.dscLocator.findDsc();
        if (!dscPath) {
            return undefined;
        }

        try {
            this.logger.debug(`Fetching schema for ${resourceType} via command`);
            const { stdout } = await execFileAsync(dscPath, ['resource', 'schema', '--resource', resourceType], {
                timeout: 10000,
            });

            const schema = JSON.parse(stdout) as JsonSchema;
            const resolved = this.schemaResolver.resolveRefs(schema);
            this.set(resourceType, resolved);
            this.logger.debug(`Fetched and cached schema for ${resourceType}`);
            return resolved;
        } catch (err) {
            this.logger.error(`Failed to fetch schema for ${resourceType}`, err as Error);
            return undefined;
        }
    }
}

// ============================================================================
// DscResourceLister Module
// ============================================================================

interface DscListResource {
    type: string;
    version?: string;
    description?: string;
    kind?: string;
    capabilities?: string[];
    properties?: string[];  // Property names returned by adapter listings
}

class DscResourceLister {
    private readonly logger: Logger;
    private readonly dscLocator: DscLocator;
    private adapters: DscListResource[] = [];

    constructor(logger: Logger, dscLocator: DscLocator) {
        this.logger = logger;
        this.dscLocator = dscLocator;
    }

    async listResources(): Promise<DscListResource[]> {
        const dscPath = await this.dscLocator.findDsc();
        if (!dscPath) {
            return [];
        }

        try {
            this.logger.debug('Discovering resources via dsc resource list...');
            const { stdout } = await execFileAsync(dscPath, ['resource', 'list', '--output-format', 'json'], {
                timeout: 30000,
            });

            const resources: DscListResource[] = [];
            this.adapters = [];
            const lines = stdout.trim().split('\n');

            for (const line of lines) {
                if (line.trim()) {
                    try {
                        const resource = JSON.parse(line) as DscListResource;
                        resources.push(resource);

                        if (resource.kind === 'adapter') {
                            this.adapters.push(resource);
                        }
                    } catch {
                        this.logger.debug(`Failed to parse resource line: ${line}`);
                    }
                }
            }

            this.logger.debug(`Discovered ${resources.length} resource(s) via dsc resource list`);
            this.logger.debug(`Found ${this.adapters.length} adapter(s): ${this.adapters.map(a => a.type).join(', ')}`);
            return resources;
        } catch (err) {
            this.logger.error('Failed to list resources via dsc', err as Error);
            return [];
        }
    }

    getAdapters(): DscListResource[] {
        return this.adapters;
    }

    async listAdapterResources(adapterType: string): Promise<DscListResource[]> {
        const dscPath = await this.dscLocator.findDsc();
        if (!dscPath) {
            return [];
        }

        try {
            this.logger.debug(`Discovering resources from adapter: ${adapterType}...`);
            const { stdout } = await execFileAsync(
                dscPath, 
                ['resource', 'list', '--adapter', adapterType, '--output-format', 'json'], 
                { timeout: 120000 }
            );

            const resources: DscListResource[] = [];
            const lines = stdout.trim().split('\n');

            for (const line of lines) {
                if (line.trim()) {
                    try {
                        const resource = JSON.parse(line) as DscListResource;
                        resources.push(resource);
                    } catch {
                        this.logger.debug(`Failed to parse adapter resource line: ${line}`);
                    }
                }
            }

            this.logger.debug(`Discovered ${resources.length} resource(s) from adapter ${adapterType}`);
            return resources;
        } catch (err) {
            this.logger.error(`Failed to list resources from adapter ${adapterType}`, err as Error);
            return [];
        }
    }

    async refreshAllAdapterResources(): Promise<Map<string, DscListResource[]>> {
        const result = new Map<string, DscListResource[]>();
        
        if (this.adapters.length === 0) {
            await this.listResources();
        }

        for (const adapter of this.adapters) {
            const resources = await this.listAdapterResources(adapter.type);
            result.set(adapter.type, resources);
        }

        return result;
    }
}

// ============================================================================
// PsAdapterLoader Module
// ============================================================================

class PsAdapterLoader {
    private readonly logger: Logger;

    constructor(logger: Logger) {
        this.logger = logger;
    }

    load(): ResourceInfo[] {
        const resources: ResourceInfo[] = [];
        
        // Map cache file names to their adapter types
        const cacheAdapterMap: Record<string, string> = {
            'PSAdapterCache.json': 'Microsoft.DSC/PowerShell',
            'WindowsPSAdapterCache.json': 'Microsoft.Windows/WindowsPowerShell',
        };
        
        for (const cachePath of this.getAllCachePaths()) {
            if (!fs.existsSync(cachePath)) {
                continue;
            }

            const fileName = path.basename(cachePath);
            const adapterType = cacheAdapterMap[fileName];

            try {
                const content = fs.readFileSync(cachePath, 'utf-8');
                const cache = JSON.parse(content) as PsAdapterCache;

                for (const resource of cache.ResourceCache) {
                    const properties: PropertyInfo[] = resource.DscResourceInfo.Properties.map(prop => ({
                        name: prop.Name,
                        type: prop.PropertyType,
                        required: prop.IsMandatory,
                    }));

                    resources.push({
                        type: resource.Type,
                        source: 'psadapter',
                        properties,
                        requireAdapter: adapterType,
                    });
                }

                this.logger.debug(`Loaded ${cache.ResourceCache.length} resource(s) from ${fileName}`);
            } catch (err) {
                this.logger.error(`Failed to load PowerShell adapter cache: ${cachePath}`, err as Error);
            }
        }

        if (resources.length > 0) {
            this.logger.debug(`Loaded ${resources.length} total PowerShell adapter resource(s)`);
        }

        return resources;
    }

    getAllCachePaths(): string[] {
        const paths: string[] = [];
        const cacheDir = this.getCacheDir();
        
        if (cacheDir) {
            paths.push(path.join(cacheDir, 'PSAdapterCache.json'));
            paths.push(path.join(cacheDir, 'WindowsPSAdapterCache.json'));
        }
        
        return paths;
    }

    getCacheDir(): string | undefined {
        if (process.platform === 'win32') {
            const localAppData = process.env.LocalAppData;
            return localAppData ? path.join(localAppData, 'dsc') : undefined;
        } else {
            const home = process.env.HOME;
            return home ? path.join(home, '.dsc') : undefined;
        }
    }

    getCachePath(): string | undefined {
        const cacheDir = this.getCacheDir();
        return cacheDir ? path.join(cacheDir, 'PSAdapterCache.json') : undefined;
    }

    getWindowsPsCachePath(): string | undefined {
        const cacheDir = this.getCacheDir();
        return cacheDir ? path.join(cacheDir, 'WindowsPSAdapterCache.json') : undefined;
    }

    hasPsAdapterCache(): boolean {
        const cachePath = this.getCachePath();
        return !!(cachePath && fs.existsSync(cachePath));
    }

    hasWindowsPsAdapterCache(): boolean {
        const cachePath = this.getWindowsPsCachePath();
        return !!(cachePath && fs.existsSync(cachePath));
    }
}

// ============================================================================
// ResourceRegistry Module
// ============================================================================

class ResourceRegistry {
    private readonly resources = new Map<string, ResourceInfo>();
    private readonly logger: Logger;
    private readonly dscLocator: DscLocator;
    private readonly manifestLoader: ManifestLoader;
    private readonly psAdapterLoader: PsAdapterLoader;
    private readonly dscResourceLister: DscResourceLister;
    private readonly schemaResolver: SchemaResolver;
    private readonly schemaCache: SchemaCache;
    private readonly persistentCache: PersistentCache;
    private mcpBridge: DscMcpBridge | null = null;
    private useMcp = true; // Try MCP first, fall back to command-based discovery
    private mcpAdapters: McpResourceSummary[] = []; // Adapters discovered via MCP

    constructor(
        logger: Logger,
        dscLocator: DscLocator,
        manifestLoader: ManifestLoader,
        psAdapterLoader: PsAdapterLoader,
        dscResourceLister: DscResourceLister,
        schemaResolver: SchemaResolver,
        schemaCache: SchemaCache,
        persistentCache: PersistentCache
    ) {
        this.logger = logger;
        this.dscLocator = dscLocator;
        this.manifestLoader = manifestLoader;
        this.psAdapterLoader = psAdapterLoader;
        this.dscResourceLister = dscResourceLister;
        this.schemaResolver = schemaResolver;
        this.schemaCache = schemaCache;
        this.persistentCache = persistentCache;
    }

    /**
     * Main discovery entry point. Checks cache first for activation, runs MCP for refresh.
     * @param useOnlyCache - If true and cache exists, use cache only (for fast activation)
     */
    async discover(useOnlyCache = false): Promise<void> {
        // Load persistent cache
        this.persistentCache.load();
        const cachedResources = this.persistentCache.getAllCachedResources();
        
        if (cachedResources.length > 0 && useOnlyCache) {
            // We have cached resources - use them for fast startup
            this.logger.info(`Loading ${cachedResources.length} resource(s) from cache...`);
            this.resources.clear();
            for (const cached of cachedResources) {
                this.resources.set(cached.type, {
                    type: cached.type,
                    version: cached.version,
                    description: cached.description,
                    kind: cached.kind,
                    source: cached.source,
                    properties: cached.properties,
                });
            }
            this.logger.info(`Loaded ${this.resources.size} resource(s) from cache`);
            
            // Don't connect MCP during fast activation - only when actually needed for refresh
            return;
        }

        // Run full discovery via MCP (merge with existing cache)
        if (this.useMcp) {
            try {
                await this.discoverViaMcp();
                return;
            } catch (error) {
                this.logger.warn(`MCP discovery failed, falling back to command-based discovery: ${(error as Error).message}`);
                this.useMcp = false; // Don't try MCP again this session
            }
        }

        await this.discoverViaCommands(false);
    }

    /**
     * Discover resources using the MCP server (dsc mcp).
     * This is more efficient as it maintains a persistent connection and uses DSC's internal caching.
     * Always discovers adapters via MCP.
     */
    private async discoverViaMcp(): Promise<void> {
        this.resources.clear();

        const dscPath = await this.dscLocator.findDsc();
        if (!dscPath) {
            throw new Error('DSC executable not found');
        }

        // Create MCP bridge if not already created
        if (!this.mcpBridge) {
            this.mcpBridge = new DscMcpBridge(this.logger);
        }

        // Force disconnect any existing connection to get a fresh process
        await this.mcpBridge.disconnect();

        // Connect to MCP server
        await this.mcpBridge.connect(dscPath);

        this.logger.info('Discovering resources via MCP...');

        // List all resources (non-adapted)
        const resources = await this.mcpBridge.listResources();
        this.logger.info(`MCP returned ${resources.length} resource(s)`);

        // Track adapters for later
        this.mcpAdapters = [];

        for (const resource of resources) {
            // Skip non-resource types (adapters, groups, imports, etc.)
            if (resource.kind && resource.kind !== 'resource' && resource.kind !== 'Resource') {
                if (resource.kind === 'adapter' || resource.kind === 'Adapter') {
                    this.mcpAdapters.push(resource);
                }
                this.logger.debug(`Skipping ${resource.type} (kind: ${resource.kind})`);
                continue;
            }

            // Check persistent cache first
            const cached = this.persistentCache.getCachedResource(resource.type);
            if (cached && cached.properties.length > 0) {
                this.resources.set(resource.type, {
                    type: resource.type,
                    description: resource.description,
                    kind: resource.kind,
                    source: cached.source,
                    properties: cached.properties,
                });
            } else {
                this.resources.set(resource.type, {
                    type: resource.type,
                    description: resource.description,
                    kind: resource.kind,
                    source: 'command',
                    properties: [],
                });
            }
        }

        this.logger.debug(`Found ${this.mcpAdapters.length} adapter(s) via MCP: ${this.mcpAdapters.map(a => a.type).join(', ')}`);

        // Discover adapter resources BEFORE schema fetching to test if concurrency is an issue
        if (this.mcpAdapters.length > 0) {
            await this.discoverAdapterResourcesMcp(this.mcpAdapters);
        }

        // Fetch schemas for resources that don't have cached properties
        await this.fetchSchemasMcp();

        this.logger.info(`Registry contains ${this.resources.size} resource(s) (via MCP)`);
        this.persistentCache.save();
    }

    /**
     * Fetch schemas for resources using MCP's show_dsc_resource tool.
     * Note: Adapted resources (from PowerShell/WMI adapters) are skipped since they don't support schema fetching.
     */
    private async fetchSchemasMcp(): Promise<void> {
        if (!this.mcpBridge) {
            return;
        }

        // Only fetch schemas for non-adapted resources that don't have cached properties
        // Adapted resources (have requireAdapter set) don't support individual schema queries
        const resourcesToFetch = Array.from(this.resources.values())
            .filter(r => r.properties.length === 0 && !r.requireAdapter);

        if (resourcesToFetch.length === 0) {
            return;
        }

        this.logger.info(`Fetching schemas for ${resourcesToFetch.length} resource(s) via MCP...`);

        // Fetch schemas with concurrency limit
        const concurrencyLimit = 5;
        let index = 0;
        let completed = 0;

        const fetchNext = async (): Promise<void> => {
            while (index < resourcesToFetch.length) {
                const resource = resourcesToFetch[index++];
                try {
                    const detail = await this.mcpBridge!.showResource(resource.type);
                    if (detail && detail.schema) {
                        const properties = this.extractProperties(detail.schema);
                        resource.schema = detail.schema;
                        resource.properties = properties;
                        resource.version = detail.version;

                        // Update cache
                        this.persistentCache.setCachedResource(resource.type, {
                            type: resource.type,
                            version: detail.version,
                            description: resource.description,
                            kind: resource.kind,
                            source: 'command',
                            properties,
                        });
                    }
                } catch (error) {
                    this.logger.debug(`Failed to fetch schema for ${resource.type}: ${(error as Error).message}`);
                }

                completed++;
                if (completed % 10 === 0) {
                    this.logger.debug(`Schema fetch progress: ${completed}/${resourcesToFetch.length}`);
                }
            }
        };

        // Run concurrent fetchers
        const fetchers = Array(Math.min(concurrencyLimit, resourcesToFetch.length))
            .fill(null)
            .map(() => fetchNext());
        await Promise.all(fetchers);

        this.logger.info(`Fetched schemas for ${completed} resource(s)`);
    }

    /**
     * Discover adapter resources during initial MCP discovery.
     * Uses MCP's list_dsc_resources with adapter filter to invoke adapters.
     * For PowerShell adapters, we prefer using the cached PSAdapterCache files if available.
     */
    private async discoverAdapterResourcesMcp(adapters: McpResourceSummary[]): Promise<void> {
        if (!this.mcpBridge) {
            this.logger.warn('MCP bridge not available for adapter discovery');
            return;
        }

        for (const adapter of adapters) {
            // Skip PowerShell adapters if we have cached data (much faster than invoking)
            if (adapter.type === 'Microsoft.DSC/PowerShell' && this.psAdapterLoader.hasPsAdapterCache()) {
                this.logger.debug(`Skipping ${adapter.type} (using cached PSAdapterCache.json)`);
                this.loadPsAdapterCache();
                continue;
            }

            if (adapter.type === 'Microsoft.Windows/WindowsPowerShell' && this.psAdapterLoader.hasWindowsPsAdapterCache()) {
                this.logger.debug(`Skipping ${adapter.type} (using cached WindowsPSAdapterCache.json)`);
                this.loadPsAdapterCache();
                continue;
            }

            // Use MCP to query adapter resources
            this.logger.info(`Querying adapter ${adapter.type} via MCP (this may take a while)...`);
            const startTime = Date.now();

            try {
                const adapterResources = await this.mcpBridge.listResources(adapter.type);
                const elapsed = Date.now() - startTime;
                
                this.logger.debug(`MCP adapter query for ${adapter.type} returned ${adapterResources.length} resources in ${elapsed}ms`);
                
                // Filter to only actual resources (not adapters/groups/etc)
                const actualResources = adapterResources.filter(r => 
                    !r.kind || r.kind === 'resource' || r.kind === 'Resource'
                );

                for (const resource of actualResources) {
                    if (!this.resources.has(resource.type)) {
                        // Adapted resources don't support individual schema queries
                        this.resources.set(resource.type, {
                            type: resource.type,
                            description: resource.description,
                            kind: resource.kind,
                            source: 'adapter',
                            properties: [],
                            requireAdapter: resource.requireAdapter,
                        });

                        this.persistentCache.setCachedResource(resource.type, {
                            type: resource.type,
                            description: resource.description,
                            kind: resource.kind,
                            source: 'adapter',
                            properties: [],
                            requireAdapter: resource.requireAdapter,
                        });
                    }
                }

                this.logger.info(`Added ${actualResources.length} resource(s) from ${adapter.type}`);
            } catch (error) {
                this.logger.warn(`Failed to query adapter ${adapter.type} via MCP: ${(error as Error).message}`);
            }
        }
    }

    /**
     * Load resources from PowerShell adapter cache files.
     */
    private loadPsAdapterCache(): void {
        const psResources = this.psAdapterLoader.load();
        for (const resource of psResources) {
            if (!this.resources.has(resource.type)) {
                this.resources.set(resource.type, resource);
                this.persistentCache.setCachedResource(resource.type, {
                    type: resource.type,
                    source: 'psadapter',
                    properties: resource.properties,
                });
            }
        }
    }

    /**
     * Dispose MCP bridge when extension deactivates.
     */
    async dispose(): Promise<void> {
        if (this.mcpBridge) {
            await this.mcpBridge.dispose();
            this.mcpBridge = null;
        }
    }

    /**
     * Original command-based discovery (fallback).
     */
    async discoverViaCommands(skipAdapters = false): Promise<void> {
        this.resources.clear();

        this.persistentCache.load();

        const nonResourceTypes = new Set<string>();

        const listedResources = await this.dscResourceLister.listResources();
        for (const resource of listedResources) {
            if (resource.kind && resource.kind !== 'resource' && resource.kind !== 'Resource') {
                this.logger.debug(`Skipping ${resource.type} (kind: ${resource.kind})`);
                nonResourceTypes.add(resource.type);
                continue;
            }

            const cached = this.persistentCache.getCachedResource(resource.type);
            if (cached && cached.properties.length > 0) {
                this.resources.set(resource.type, {
                    type: resource.type,
                    version: resource.version,
                    description: resource.description,
                    kind: resource.kind,
                    source: cached.source,
                    properties: cached.properties,
                });
            } else {
                this.resources.set(resource.type, {
                    type: resource.type,
                    version: resource.version,
                    description: resource.description,
                    kind: resource.kind,
                    source: 'command',
                    properties: [],
                });
            }
        }

        const manifestPaths = await this.dscLocator.findResourceManifests();
        for (const manifestPath of manifestPaths) {
            const currentHash = PersistentCache.computeFileHash(manifestPath);
            const storedHash = this.persistentCache.getStoredHash(manifestPath);

            if (currentHash && currentHash === storedHash) {
                const manifest = this.manifestLoader.load(manifestPath);
                if (manifest) {
                    if (nonResourceTypes.has(manifest.type)) {
                        continue;
                    }
                    const cached = this.persistentCache.getCachedResource(manifest.type);
                    if (cached && cached.properties.length > 0) {
                        const existing = this.resources.get(manifest.type);
                        if (existing) {
                            existing.properties = cached.properties;
                            existing.source = cached.source;
                        }
                        continue;
                    }
                }
            }

            const manifest = this.manifestLoader.load(manifestPath);
            if (manifest) {
                if (nonResourceTypes.has(manifest.type)) {
                    continue;
                }
                const resourceInfo = this.manifestToResourceInfo(manifest, manifestPath);
                if (resourceInfo) {
                    const existing = this.resources.get(resourceInfo.type);
                    if (existing) {
                        if (resourceInfo.schema) {
                            existing.schema = resourceInfo.schema;
                            existing.properties = resourceInfo.properties;
                            existing.source = 'manifest';
                        }
                    } else {
                        this.resources.set(resourceInfo.type, resourceInfo);
                    }

                    if (currentHash) {
                        this.persistentCache.setHash(manifestPath, currentHash);
                        this.persistentCache.setCachedResource(resourceInfo.type, {
                            type: resourceInfo.type,
                            version: resourceInfo.version,
                            description: resourceInfo.description,
                            source: resourceInfo.source,
                            properties: resourceInfo.properties,
                            hash: currentHash,
                        });
                    }
                }
            }
        }

        const psCacheExists = this.psAdapterLoader.hasPsAdapterCache();
        const windowsPsCacheExists = this.psAdapterLoader.hasWindowsPsAdapterCache();

        if (psCacheExists || windowsPsCacheExists) {
            const psResources = this.psAdapterLoader.load();
            for (const resource of psResources) {
                if (nonResourceTypes.has(resource.type)) {
                    continue;
                }
                if (!this.resources.has(resource.type)) {
                    this.resources.set(resource.type, resource);

                    this.persistentCache.setCachedResource(resource.type, {
                        type: resource.type,
                        source: 'psadapter',
                        properties: resource.properties,
                    });
                }
            }
        }

        if (skipAdapters) {
            const cachedResources = this.persistentCache.getAllCachedResources();
            for (const cached of cachedResources) {
                if (!this.resources.has(cached.type)) {
                    this.resources.set(cached.type, {
                        type: cached.type,
                        version: cached.version,
                        description: cached.description,
                        kind: cached.kind,
                        source: cached.source,
                        properties: cached.properties,
                    });
                }
            }
        }

        this.logger.debug(`Registry contains ${this.resources.size} resource(s)`);

        this.prefetchSchemas();

        if (!skipAdapters) {
            await this.discoverAdapterResources(psCacheExists, windowsPsCacheExists);
        }
    }

    private async discoverAdapterResources(skipPowerShell: boolean, skipWindowsPowerShell: boolean): Promise<void> {
        const adapters = this.dscResourceLister.getAdapters();
        if (adapters.length === 0) {
            return;
        }

        for (const adapter of adapters) {
            if (adapter.type === 'Microsoft.DSC/PowerShell' && skipPowerShell) {
                this.logger.debug(`Skipping ${adapter.type} adapter (using cached PSAdapterCache.json)`);
                continue;
            }

            if (adapter.type === 'Microsoft.Windows/WindowsPowerShell' && skipWindowsPowerShell) {
                this.logger.debug(`Skipping ${adapter.type} adapter (using cached WindowsPSAdapterCache.json)`);
                continue;
            }

            this.logger.debug(`Querying adapter: ${adapter.type}...`);
            const resources = await this.dscResourceLister.listAdapterResources(adapter.type);

            const actualResources = resources.filter(r => 
                !r.kind || r.kind === 'resource' || r.kind === 'Resource'
            );

            for (const resource of actualResources) {
                const propertyInfos: PropertyInfo[] = (resource.properties || []).map(name => ({
                    name,
                    type: 'unknown',
                    description: undefined,
                    required: false,
                }));

                const existing = this.resources.get(resource.type);
                if (existing) {
                    existing.version = resource.version || existing.version;
                    existing.description = resource.description || existing.description;
                    if (propertyInfos.length > 0 && existing.properties.length === 0) {
                        existing.properties = propertyInfos;
                    }
                } else {
                    this.resources.set(resource.type, {
                        type: resource.type,
                        version: resource.version,
                        description: resource.description,
                        kind: resource.kind,
                        source: 'psadapter',
                        properties: propertyInfos,
                    });
                }

                this.persistentCache.setCachedResource(resource.type, {
                    type: resource.type,
                    version: resource.version,
                    description: resource.description,
                    kind: resource.kind,
                    source: 'psadapter',
                    properties: propertyInfos,
                });
            }

            this.logger.debug(`Added ${actualResources.length} resource(s) from ${adapter.type}`);
        }

        this.persistentCache.save();
    }

    private prefetchSchemas(): void {
        const schemaFetchableKinds = new Set(['resource', 'Resource', undefined]);
        const resourcesToFetch = Array.from(this.resources.values())
            .filter(r => r.source === 'command' && r.properties.length === 0 && schemaFetchableKinds.has(r.kind));

        if (resourcesToFetch.length === 0) {
            this.persistentCache.save();
            return;
        }

        this.logger.debug(`Pre-fetching schemas for ${resourcesToFetch.length} resource(s)...`);

        const concurrencyLimit = 5;
        let index = 0;
        let completed = 0;

        const fetchNext = async (): Promise<void> => {
            while (index < resourcesToFetch.length) {
                const resource = resourcesToFetch[index++];
                try {
                    const schema = await this.schemaCache.fetchViaCommand(resource.type);
                    if (schema) {
                        resource.schema = schema;
                        resource.properties = this.extractProperties(schema);

                        this.persistentCache.setCachedResource(resource.type, {
                            type: resource.type,
                            version: resource.version,
                            description: resource.description,
                            kind: resource.kind,
                            source: 'command',
                            properties: resource.properties,
                        });
                    }
                } catch (_err) {
                    this.logger.debug(`Failed to prefetch schema for ${resource.type}`);
                }
                completed++;
            }
        };

        const fetchers: Promise<void>[] = [];
        for (let i = 0; i < Math.min(concurrencyLimit, resourcesToFetch.length); i++) {
            fetchers.push(fetchNext());
        }

        Promise.all(fetchers).then(() => {
            this.logger.debug(`Pre-fetched schemas for ${completed} resource(s)`);
            this.persistentCache.save();
        });
    }

    private manifestToResourceInfo(manifest: ResourceManifest, manifestPath: string): ResourceInfo | undefined {
        let schema: JsonSchema | undefined;
        let properties: PropertyInfo[] = [];

        if (manifest.schema?.embedded) {
            schema = this.schemaResolver.resolveRefs(manifest.schema.embedded);
            this.schemaCache.set(manifest.type, schema);
            properties = this.extractProperties(schema);
        }

        return {
            type: manifest.type,
            version: manifest.version,
            description: manifest.description,
            schema,
            source: manifest.schema?.embedded ? 'manifest' : 'command',
            manifestPath,
            properties,
        };
    }

    private extractProperties(schema: JsonSchema): PropertyInfo[] {
        const properties: PropertyInfo[] = [];
        const required = new Set(schema.required || []);

        if (schema.properties) {
            for (const [name, prop] of Object.entries(schema.properties)) {
                if (prop.readOnly || name.startsWith('$')) {
                    continue;
                }

                properties.push({
                    name,
                    type: Array.isArray(prop.type) ? prop.type.join(' | ') : prop.type,
                    description: prop.description || prop.markdownDescription,
                    required: required.has(name),
                    enum: prop.enum,
                });
            }
        }

        return properties;
    }

    getAll(): ResourceInfo[] {
        return Array.from(this.resources.values());
    }

    get(resourceType: string): ResourceInfo | undefined {
        return this.resources.get(resourceType);
    }

    async getWithSchema(resourceType: string): Promise<ResourceInfo | undefined> {
        const resource = this.resources.get(resourceType);
        if (!resource) {
            return undefined;
        }

        if (resource.properties.length > 0) {
            return resource;
        }

        if (resource.source === 'command' || !resource.schema) {
            const schema = await this.schemaCache.fetchViaCommand(resourceType);
            if (schema) {
                resource.schema = schema;
                resource.properties = this.extractProperties(schema);
            }
        }

        return resource;
    }

    getAdapters(): DscListResource[] {
        // If we have MCP adapters, convert them to DscListResource format
        if (this.mcpAdapters.length > 0) {
            return this.mcpAdapters.map(a => ({
                type: a.type,
                kind: a.kind,
                description: a.description,
            }));
        }
        // Fall back to command-based adapters
        return this.dscResourceLister.getAdapters();
    }

    async refreshAdapterResources(): Promise<{ adapters: number; resources: number }> {
        this.logger.debug('Refreshing adapter resources...');
        
        // Always use command-based adapter discovery (dsc resource list --adapter)
        // because MCP's list_dsc_resources with adapter filter doesn't invoke the adapter
        // in a way that returns resources quickly
        
        // Get adapter list from MCP or command discovery
        let allAdapters: Array<{ type: string; kind?: string; description?: string }>;
        
        if (this.mcpAdapters.length > 0) {
            // Use MCP adapter list, but query via command
            allAdapters = this.mcpAdapters;
        } else {
            // Fall back to command-based adapter discovery
            const adapters = this.dscResourceLister.getAdapters();
            if (adapters.length === 0) {
                await this.dscResourceLister.listResources();
            }
            allAdapters = this.dscResourceLister.getAdapters();
        }

        let totalResources = 0;

        for (const adapter of allAdapters) {
            this.logger.debug(`Querying adapter: ${adapter.type}...`);
            const resources = await this.dscResourceLister.listAdapterResources(adapter.type);

            const actualResources = resources.filter(r => 
                !r.kind || r.kind === 'resource' || r.kind === 'Resource'
            );

            for (const resource of actualResources) {
                const propertyInfos: PropertyInfo[] = (resource.properties || []).map(name => ({
                    name,
                    type: 'unknown',
                    description: undefined,
                    required: false,
                }));

                const existing = this.resources.get(resource.type);
                if (existing) {
                    existing.version = resource.version || existing.version;
                    existing.description = resource.description || existing.description;
                    if (propertyInfos.length > 0 && existing.properties.length === 0) {
                        existing.properties = propertyInfos;
                    }
                } else {
                    this.resources.set(resource.type, {
                        type: resource.type,
                        version: resource.version,
                        description: resource.description,
                        kind: resource.kind,
                        source: 'psadapter',
                        properties: propertyInfos,
                    });
                }

                this.persistentCache.setCachedResource(resource.type, {
                    type: resource.type,
                    version: resource.version,
                    description: resource.description,
                    kind: resource.kind,
                    source: 'psadapter',
                    properties: propertyInfos,
                });

                totalResources++;
            }
        }

        this.persistentCache.save();
        this.logger.debug(`Refreshed ${totalResources} resource(s) from ${allAdapters.length} adapter(s)`);
        return { adapters: allAdapters.length, resources: totalResources };
    }

    /**
     * Refresh adapter resources using MCP.
     */
    private async refreshAdapterResourcesMcp(): Promise<{ adapters: number; resources: number }> {
        if (!this.mcpBridge) {
            throw new Error('MCP bridge not connected');
        }

        let totalResources = 0;

        for (const adapter of this.mcpAdapters) {
            this.logger.debug(`Querying adapter ${adapter.type} via MCP...`);

            try {
                const adapterResources = await this.mcpBridge.listResources(adapter.type);
                
                const actualResources = adapterResources.filter(r => 
                    !r.kind || r.kind === 'resource' || r.kind === 'Resource'
                );

                for (const resource of actualResources) {
                    if (!this.resources.has(resource.type)) {
                        this.resources.set(resource.type, {
                            type: resource.type,
                            description: resource.description,
                            kind: resource.kind,
                            source: 'psadapter',
                            properties: [],
                        });

                        this.persistentCache.setCachedResource(resource.type, {
                            type: resource.type,
                            description: resource.description,
                            kind: resource.kind,
                            source: 'psadapter',
                            properties: [],
                        });
                    }
                    totalResources++;
                }

                this.logger.debug(`Added ${actualResources.length} resource(s) from ${adapter.type}`);
            } catch (error) {
                this.logger.debug(`Failed to query adapter ${adapter.type}: ${(error as Error).message}`);
            }
        }

        this.persistentCache.save();
        this.logger.debug(`Refreshed ${totalResources} resource(s) from ${this.mcpAdapters.length} adapter(s) via MCP`);
        return { adapters: this.mcpAdapters.length, resources: totalResources };
    }
}

// ============================================================================
// CompletionProvider Module
// ============================================================================

class DscCompletionProvider implements vscode.CompletionItemProvider {
    private readonly logger: Logger;
    private readonly registry: ResourceRegistry;

    constructor(logger: Logger, registry: ResourceRegistry) {
        this.logger = logger;
        this.registry = registry;
    }

    async provideCompletionItems(
        document: vscode.TextDocument,
        position: vscode.Position,
        _token: vscode.CancellationToken,
        _context: vscode.CompletionContext
    ): Promise<vscode.CompletionItem[] | undefined> {
        const lineText = document.lineAt(position).text;
        const linePrefix = lineText.slice(0, position.character);

        const typeCompletionContext = this.getTypeCompletionContext(linePrefix, document, position);
        if (typeCompletionContext) {
            return this.provideTypeCompletions(typeCompletionContext.isFirstEntry, typeCompletionContext.siblingIndent);
        }

        const valueContext = this.getValueCompletionContext(linePrefix);
        if (valueContext) {
            const resourceType = this.findCurrentResourceType(document, position);
            if (resourceType) {
                return await this.provideValueCompletions(resourceType, valueContext.propertyName);
            }
        }

        const resourceType = this.findCurrentResourceType(document, position);
        if (resourceType && this.isPropertyCompletion(document, position, linePrefix)) {
            return await this.providePropertyCompletions(resourceType);
        }

        return undefined;
    }

    private getTypeCompletionContext(linePrefix: string, document: vscode.TextDocument, position: vscode.Position): { isFirstEntry: boolean; siblingIndent: string } | undefined {
        const firstEntryMatch = linePrefix.match(/^(\s*)-\s*type:\s*$/);
        if (firstEntryMatch) {
            const hasName = this.hasNameInCurrentResource(document, position);
            return { isFirstEntry: !hasName, siblingIndent: '  ' };
        }
        const regularMatch = linePrefix.match(/^(\s*)type:\s*$/);
        if (regularMatch) {
            return { isFirstEntry: false, siblingIndent: '' };
        }
        return undefined;
    }

    private hasNameInCurrentResource(document: vscode.TextDocument, position: vscode.Position): boolean {
        const currentLine = document.lineAt(position).text;
        const currentIndent = currentLine.match(/^(\s*)/)?.[1].length || 0;
        
        const startLine = Math.max(0, position.line - 10);
        const endLine = Math.min(document.lineCount - 1, position.line + 10);
        
        // Check ABOVE current line for name:
        for (let line = startLine; line < position.line; line++) {
            const lineText = document.lineAt(line).text;
            const lineIndent = lineText.match(/^(\s*)/)?.[1].length || 0;
            
            if (lineText.match(/^\s*-\s*name:/)) {
                return true;
            }
            
            if ((lineIndent === currentIndent || lineIndent === currentIndent + 2) && lineText.match(/^\s*name:/)) {
                return true;
            }
            
            if (lineText.match(/^\s*-\s*type:/) && lineIndent <= currentIndent) {
                break;
            }
        }
        
        // Check BELOW current line (name: manually typed after type:)
        for (let line = position.line + 1; line <= endLine; line++) {
            const lineText = document.lineAt(line).text;
            const lineIndent = lineText.match(/^(\s*)/)?.[1].length || 0;
            
            if ((lineIndent === currentIndent + 2) && lineText.match(/^\s*name:/)) {
                return true;
            }
            
            if (lineText.match(/^\s*-\s*type:/) && lineIndent <= currentIndent) {
                break;
            }
            
            if (lineIndent === currentIndent + 2 && lineText.match(/^\s*\w+:/)) {
                break;
            }
        }
        
        return false;
    }

    private getValueCompletionContext(linePrefix: string): { propertyName: string } | undefined {
        const match = linePrefix.match(/^\s+(\w+):\s*$/);
        if (match) {
            return { propertyName: match[1] };
        }
        return undefined;
    }

    private isPropertyCompletion(document: vscode.TextDocument, position: vscode.Position, linePrefix: string): boolean {
        if (/:\s*$/.test(linePrefix)) {
            return false;
        }
        const text = document.getText(new vscode.Range(0, 0, position.line, position.character));
        const lines = text.split('\n');

        let inProperties = false;
        let propertiesIndent = -1;

        for (let i = lines.length - 1; i >= 0; i--) {
            const line = lines[i];
            const match = line.match(/^(\s*)properties:\s*$/);
            if (match) {
                propertiesIndent = match[1].length;
                inProperties = true;
                break;
            }
            if (/^\s*-?\s*type:/.test(line)) {
                break;
            }
        }

        if (!inProperties) {
            return false;
        }

        const currentLine = document.lineAt(position).text;
        const currentIndent = currentLine.match(/^(\s*)/)?.[1].length || 0;

        return currentIndent > propertiesIndent;
    }

    private findCurrentResourceType(document: vscode.TextDocument, position: vscode.Position): string | undefined {
        for (let line = position.line; line >= 0; line--) {
            const lineText = document.lineAt(line).text;
            const match = lineText.match(/^\s*-?\s*type:\s*(\S+)/);
            if (match) {
                return match[1];
            }
        }
        return undefined;
    }

    private provideTypeCompletions(isFirstEntry: boolean, siblingIndent: string): vscode.CompletionItem[] {
        const completions: vscode.CompletionItem[] = [];
        const resources = this.registry.getAll();
        const nestedIndent = siblingIndent + '  ';

        for (const resource of resources) {
            // Filter out $ prefixed props and 'name' (it's a DSC field, not a resource property)
            const completableProps = resource.properties.filter(p => !p.name.startsWith('$') && p.name !== 'name');

            const allPropsItem = new vscode.CompletionItem(resource.type, vscode.CompletionItemKind.Class);
            allPropsItem.detail = resource.description || `DSC Resource (${resource.source})`;
            allPropsItem.documentation = new vscode.MarkdownString(
                `**${resource.type}**\n\nSource: ${resource.source}${resource.version ? `\nVersion: ${resource.version}` : ''}`
            );

            let insertText = resource.type;
            let tabStop = 1;
            
            if (isFirstEntry) {
                insertText += `\n${siblingIndent}name: $${tabStop++}`;
            }
            
            if (completableProps.length > 0) {
                insertText += `\n${siblingIndent}properties:`;
                for (const prop of completableProps) {
                    insertText += `\n${nestedIndent}${prop.name}: $${tabStop++}`;
                }
            }
            insertText += '$0';
            
            allPropsItem.insertText = new vscode.SnippetString(insertText);
            allPropsItem.sortText = resource.type + '0';
            completions.push(allPropsItem);

            const requiredProps = completableProps.filter(p => p.required);
            if (requiredProps.length > 0 && requiredProps.length < completableProps.length) {
                const keysOnlyItem = new vscode.CompletionItem(
                    `${resource.type} [required only]`,
                    vscode.CompletionItemKind.Snippet
                );
                keysOnlyItem.detail = 'Insert with required properties only';
                keysOnlyItem.filterText = resource.type;
                keysOnlyItem.sortText = resource.type + '1';

                let keysInsertText = resource.type;
                let reqTabStop = 1;
                
                if (isFirstEntry) {
                    keysInsertText += `\n${siblingIndent}name: $${reqTabStop++}`;
                }
                
                if (requiredProps.length > 0) {
                    keysInsertText += `\n${siblingIndent}properties:`;
                    for (const prop of requiredProps) {
                        keysInsertText += `\n${nestedIndent}${prop.name}: $${reqTabStop++}`;
                    }
                }
                keysInsertText += '$0';
                
                keysOnlyItem.insertText = new vscode.SnippetString(keysInsertText);
                completions.push(keysOnlyItem);
            }
        }

        this.logger.debug(`Providing ${completions.length} type completion(s)`);
        return completions;
    }

    private async providePropertyCompletions(resourceType: string): Promise<vscode.CompletionItem[]> {
        const completions: vscode.CompletionItem[] = [];
        const resource = await this.registry.getWithSchema(resourceType);

        if (!resource) {
            return completions;
        }

        for (const prop of resource.properties) {
            // Skip 'name' as it's a DSC field, not a resource property
            if (prop.name.toLowerCase() === 'name') {
                continue;
            }

            const item = new vscode.CompletionItem(prop.name, vscode.CompletionItemKind.Property);
            item.detail = prop.type || 'property';

            const docParts: string[] = [];
            if (prop.required) {
                docParts.push('**Required**');
            }
            if (prop.description) {
                docParts.push(prop.description);
            }
            if (prop.enum) {
                docParts.push(`\n\nAllowed values: ${prop.enum.map(v => `\`${v}\``).join(', ')}`);
            }

            if (docParts.length > 0) {
                item.documentation = new vscode.MarkdownString(docParts.join('\n\n'));
            }

            item.insertText = new vscode.SnippetString(`${prop.name}: `);

            item.sortText = prop.required ? `0_${prop.name}` : `1_${prop.name}`;

            completions.push(item);

            if (prop.enum) {
                for (const value of prop.enum) {
                    const enumItem = new vscode.CompletionItem(
                        `${prop.name}: ${value}`,
                        vscode.CompletionItemKind.EnumMember
                    );
                    enumItem.filterText = prop.name;
                    enumItem.insertText = new vscode.SnippetString(`${prop.name}: ${value}`);
                    enumItem.detail = `${prop.name} = ${value}`;
                    enumItem.sortText = prop.required ? `0_${prop.name}_${value}` : `1_${prop.name}_${value}`;
                    completions.push(enumItem);
                }
            }

            if (prop.type === 'boolean') {
                for (const value of [true, false]) {
                    const boolItem = new vscode.CompletionItem(
                        `${prop.name}: ${value}`,
                        vscode.CompletionItemKind.Value
                    );
                    boolItem.filterText = prop.name;
                    boolItem.insertText = new vscode.SnippetString(`${prop.name}: ${value}`);
                    boolItem.detail = `${prop.name} = ${value}`;
                    boolItem.sortText = prop.required ? `0_${prop.name}_${value}` : `1_${prop.name}_${value}`;
                    completions.push(boolItem);
                }
            }
        }

        this.logger.debug(`Providing ${completions.length} property completion(s) for ${resourceType}`);
        return completions;
    }

    private async provideValueCompletions(resourceType: string, propertyName: string): Promise<vscode.CompletionItem[]> {
        const completions: vscode.CompletionItem[] = [];
        const resource = await this.registry.getWithSchema(resourceType);

        if (!resource) {
            return completions;
        }

        const prop = resource.properties.find(p => p.name === propertyName);
        if (!prop) {
            return completions;
        }

        const propType = prop.type || '';

        const typeIncludes = (baseType: string): boolean => {
            return propType === baseType || propType.includes(baseType);
        };

        if (typeIncludes('boolean')) {
            for (const value of [true, false]) {
                const item = new vscode.CompletionItem(String(value), vscode.CompletionItemKind.Value);
                item.detail = `${propertyName} = ${value}`;
                item.insertText = String(value);
                completions.push(item);
            }
        }

        if (typeIncludes('null')) {
            const item = new vscode.CompletionItem('null', vscode.CompletionItemKind.Value);
            item.detail = `${propertyName} = null`;
            item.insertText = 'null';
            completions.push(item);
        }

        if (prop.enum) {
            for (const value of prop.enum) {
                const item = new vscode.CompletionItem(String(value), vscode.CompletionItemKind.EnumMember);
                item.detail = `${propertyName} = ${value}`;
                item.insertText = String(value);
                if (prop.description) {
                    item.documentation = new vscode.MarkdownString(prop.description);
                }
                completions.push(item);
            }
        }

        if (typeIncludes('integer') || typeIncludes('number')) {
            const item = new vscode.CompletionItem('<number>', vscode.CompletionItemKind.Value);
            item.detail = `Enter a numeric value`;
            item.insertText = new vscode.SnippetString('${1:0}');
            if (prop.description) {
                item.documentation = new vscode.MarkdownString(prop.description);
            }
            completions.push(item);
        }

        if (typeIncludes('string') && !prop.enum) {
            const item = new vscode.CompletionItem('<string>', vscode.CompletionItemKind.Value);
            item.detail = 'Enter a string value';
            item.insertText = new vscode.SnippetString('${1:value}');
            if (prop.description) {
                item.documentation = new vscode.MarkdownString(prop.description);
            }
            completions.push(item);
        }

        if (typeIncludes('array')) {
            const item = new vscode.CompletionItem('<array>', vscode.CompletionItemKind.Value);
            item.detail = 'Enter array items';
            item.insertText = new vscode.SnippetString('\n  - ${1:item}');
            if (prop.description) {
                item.documentation = new vscode.MarkdownString(prop.description);
            }
            completions.push(item);
        }

        if (typeIncludes('object')) {
            const item = new vscode.CompletionItem('<object>', vscode.CompletionItemKind.Value);
            item.detail = 'Enter object properties';
            item.insertText = new vscode.SnippetString('\n  ${1:key}: ${2:value}');
            if (prop.description) {
                item.documentation = new vscode.MarkdownString(prop.description);
            }
            completions.push(item);
        }

        this.logger.debug(`Providing ${completions.length} value completion(s) for ${propertyName}`);
        return completions;
    }
}

// ============================================================================
// Extension Activation
// ============================================================================

let logger: Logger;

export async function activate(context: vscode.ExtensionContext): Promise<void> {
    logger = new Logger('Microsoft DSC');
    logger.info('Activating Microsoft DSC extension...');

    const dscLocator = new DscLocator(logger);
    const manifestLoader = new ManifestLoader(logger);
    const psAdapterLoader = new PsAdapterLoader(logger);
    const dscResourceLister = new DscResourceLister(logger, dscLocator);
    const schemaResolver = new SchemaResolver(logger);
    const persistentCache = new PersistentCache(logger);

    await dscLocator.findDsc();

    const schemaCache = new SchemaCache(logger, dscLocator, schemaResolver);
    const registry = new ResourceRegistry(
        logger,
        dscLocator,
        manifestLoader,
        psAdapterLoader,
        dscResourceLister,
        schemaResolver,
        schemaCache,
        persistentCache
    );

    await registry.discover(true);

    const completionProvider = new DscCompletionProvider(logger, registry);
    const providerDisposable = vscode.languages.registerCompletionItemProvider(
        { language: 'yaml', pattern: '**/*.dsc.{config.,}{yaml,yml}' },
        completionProvider,
        ':'
    );

    context.subscriptions.push(providerDisposable);

    const dscRoot = dscLocator.getDscRoot();
    if (dscRoot) {
        const watcher = vscode.workspace.createFileSystemWatcher(
            new vscode.RelativePattern(dscRoot, '**/*.dsc.resource.{json,yaml,yml}')
        );

        watcher.onDidChange(() => registry.discover(true));
        watcher.onDidCreate(() => registry.discover(true));
        watcher.onDidDelete(() => registry.discover(true));

        context.subscriptions.push(watcher);
    }

    const clearCacheCommand = vscode.commands.registerCommand('dsc.clearCache', async () => {
        logger.debug('Clearing DSC cache...');
        persistentCache.clear();
        persistentCache.save();
        await registry.discover(false); // Force full discovery
        vscode.window.showInformationMessage(`DSC cache cleared. Discovered ${registry.getAll().length} resource(s)`);
    });

    context.subscriptions.push(clearCacheCommand);
    context.subscriptions.push({ dispose: () => logger.dispose() });
    context.subscriptions.push({ dispose: () => registry.dispose() });

    logger.info(`Activated Microsoft DSC extension with ${registry.getAll().length} resource(s)`);
}

export function deactivate(): void {
    logger?.info('Microsoft DSC extension deactivated');
}