// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { ExpressionParseResult, JsonSchema, Log } from '../types';
import { mcpToolPayload } from './parsers';

const CONNECT_TIMEOUT_MS = 15000;
const CALL_TIMEOUT_MS = 15000;
const DEFAULT_IDLE_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_EXPRESSION_BYTES = 64 * 1024;
const MAX_BATCH_SIZE = 512;
const MAX_BATCH_BYTES = 1024 * 1024;
const MAX_CACHE_ENTRIES = 1024;

export type ServerSubcommand = 'server' | 'mcp';
export type TransportFactory = (dscPath: string, subcommand: ServerSubcommand) => Transport;
type FeatureSupport = 'unknown' | 'supported' | 'unsupported';

export interface McpResourceDetail {
    type: string;
    kind?: string;
    version?: string;
    capabilities?: string[];
    description?: string;
    author?: string;
    schema?: JsonSchema | null;
}

export interface ParseExpressionOptions {
    includeTokens?: boolean;
    includeAst?: boolean;
    signal?: AbortSignal;
}

interface CachedParseEntry {
    result: ExpressionParseResult;
    hasTokens: boolean;
    hasAst: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isParseResult(value: unknown): value is ExpressionParseResult {
    return isRecord(value) && typeof value.isExpression === 'boolean' && typeof value.valid === 'boolean' && Array.isArray(value.errors);
}

function isUnsupportedToolError(error: unknown): boolean {
    if (!error || typeof error !== 'object') {
        return false;
    }
    const code = (error as { code?: unknown }).code;
    const message = String((error as { message?: unknown }).message ?? '');
    return code === -32601 || code === -32602 || /tool not found|unknown tool|method not found/i.test(message);
}

function chunkExpressions(expressions: string[]): string[][] {
    const batches: string[][] = [];
    let current: string[] = [];
    let currentBytes = 0;

    for (const expression of expressions) {
        const bytes = Buffer.byteLength(expression, 'utf8');
        if (bytes > MAX_EXPRESSION_BYTES) {
            continue;
        }
        if (current.length > 0 && (current.length >= MAX_BATCH_SIZE || currentBytes + bytes > MAX_BATCH_BYTES)) {
            batches.push(current);
            current = [];
            currentBytes = 0;
        }
        current.push(expression);
        currentBytes += bytes;
    }

    if (current.length > 0) {
        batches.push(current);
    }
    return batches;
}

/**
 * Persistent client for the JSON-RPC / MCP server built into dsc (`dsc server` on 3.3+, falling
 * back to `dsc mcp` on 3.2.x). Reused across resource schema discovery and expression parsing,
 * and disposed automatically after an idle period.
 */
export class DscMcpBridge {
    private client: Client | undefined;
    private transport: Transport | undefined;
    private connectedPath: string | undefined;
    private connectPromise: Promise<void> | undefined;
    private idleTimer: ReturnType<typeof setTimeout> | undefined;
    private disposed = false;

    private readonly subcommands = new Map<string, ServerSubcommand>();
    private readonly unavailablePaths = new Set<string>();
    private readonly parseSupport = new Map<string, FeatureSupport>();
    private readonly parseCache = new Map<string, CachedParseEntry>();
    private cachePath: string | undefined;
    private readonly connectListeners = new Set<() => void>();

    constructor(
        private readonly log: Log,
        private readonly idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS,
        private readonly transportFactory?: TransportFactory,
    ) {}

    onDidConnect(listener: () => void): { dispose(): void } {
        this.connectListeners.add(listener);
        return { dispose: () => this.connectListeners.delete(listener) };
    }

    private emitConnected(): void {
        for (const listener of [...this.connectListeners]) {
            try {
                listener();
            } catch (error) {
                this.log.error('A server connect listener failed', error);
            }
        }
    }

    isConnected(dscPath?: string): boolean {
        return !!this.client && (!dscPath || this.connectedPath === dscPath);
    }

    isUnavailable(dscPath: string): boolean {
        return this.unavailablePaths.has(dscPath);
    }

    isParseExpressionUnsupported(dscPath: string): boolean {
        return this.parseSupport.get(dscPath) === 'unsupported';
    }

    /** Clears cached capability flags and parsed expressions (e.g. after `dsc.path` or `dsc.refresh`). */
    reset(): void {
        this.unavailablePaths.clear();
        this.parseSupport.clear();
        this.subcommands.clear();
        this.parseCache.clear();
        void this.disconnect();
    }

    private clearIdleTimer(): void {
        if (this.idleTimer) {
            clearTimeout(this.idleTimer);
            this.idleTimer = undefined;
        }
    }

    private touchIdleTimer(): void {
        this.clearIdleTimer();
        if (this.disposed || !this.client || this.idleTimeoutMs <= 0) {
            return;
        }
        this.idleTimer = setTimeout(() => {
            this.idleTimer = undefined;
            this.log.debug('Disposing idle DSC server connection');
            void this.disconnect();
        }, this.idleTimeoutMs);
        this.idleTimer.unref?.();
    }

    async connect(dscPath: string): Promise<void> {
        if (this.disposed) {
            throw new Error('DSC server bridge is disposed');
        }
        if (this.client && this.connectedPath === dscPath) {
            this.touchIdleTimer();
            return;
        }
        if (this.connectPromise && this.connectedPath === dscPath) {
            return this.connectPromise;
        }
        if (this.connectPromise) {
            await this.connectPromise.catch(() => undefined);
        }
        if (this.client && this.connectedPath !== dscPath) {
            await this.disconnect();
        }
        if (this.cachePath !== dscPath) {
            this.parseCache.clear();
            this.cachePath = dscPath;
        }

        this.connectedPath = dscPath;
        const promise = this.establishConnection(dscPath).finally(() => {
            if (this.connectPromise === promise) {
                this.connectPromise = undefined;
            }
        });
        this.connectPromise = promise;
        return promise;
    }

    /** Starts connecting in the background without blocking callers; notifies `onDidConnect` on success. */
    startConnect(dscPath: string): void {
        if (this.disposed || this.isConnected(dscPath) || this.connectPromise || this.unavailablePaths.has(dscPath)) {
            return;
        }
        void this.connect(dscPath).catch(() => undefined);
    }

    private async establishConnection(dscPath: string): Promise<void> {
        const preferred = this.subcommands.get(dscPath);
        const candidates: ServerSubcommand[] = preferred ? [preferred] : ['server', 'mcp'];
        let lastError: unknown;

        for (const subcommand of candidates) {
            try {
                await this.connectWithSubcommand(dscPath, subcommand);
                this.subcommands.set(dscPath, subcommand);
                this.unavailablePaths.delete(dscPath);
                this.touchIdleTimer();
                if (!this.disposed) {
                    this.emitConnected();
                }
                return;
            } catch (error) {
                lastError = error;
                this.log.debug(`Connecting with \`dsc ${subcommand}\` failed: ${error instanceof Error ? error.message : String(error)}`);
            }
        }

        this.connectedPath = undefined;
        this.unavailablePaths.add(dscPath);
        throw lastError instanceof Error ? lastError : new Error(String(lastError ?? 'Failed to connect to DSC server'));
    }

    private async connectWithSubcommand(dscPath: string, subcommand: ServerSubcommand): Promise<void> {
        this.log.debug(`Connecting to the DSC server: ${dscPath} ${subcommand}`);
        let transport: Transport;
        if (this.transportFactory) {
            transport = this.transportFactory(dscPath, subcommand);
        } else {
            const stdio = new StdioClientTransport({
                command: dscPath,
                args: ['--trace-format', 'plaintext', subcommand],
                // dsc needs the full environment, PSModulePath in particular.
                env: process.env as Record<string, string>,
                // Keep the server's trace output out of the extension host's own stderr.
                stderr: 'pipe',
            });
            stdio.stderr?.on('data', (chunk: Buffer) => this.log.trace(chunk.toString('utf-8').trimEnd()));
            transport = stdio;
        }
        const client = new Client({ name: 'vscode-dsc-completion', version: '1.0.0' }, { capabilities: {} });
        try {
            // A dsc without the server exits at once, which fails the handshake immediately; the
            // timeout covers one that starts but never answers.
            await client.connect(transport, { timeout: CONNECT_TIMEOUT_MS });
        } catch (error) {
            await transport.close().catch(() => undefined);
            throw error;
        }
        const prevOnClose = transport.onclose;
        transport.onclose = () => {
            prevOnClose?.();
            if (this.transport === transport) {
                this.clearIdleTimer();
                this.client = undefined;
                this.transport = undefined;
                this.connectedPath = undefined;
            }
        };
        const prevOnError = transport.onerror;
        transport.onerror = error => {
            prevOnError?.(error);
            this.log.debug(`DSC server transport error: ${error.message}`);
        };
        this.client = client;
        this.transport = transport;
        this.log.debug(`Connected to the DSC server (${subcommand})`);
    }

    /** Details of a resource including its schema; undefined when the server can't provide them. */
    async showResource(type: string): Promise<McpResourceDetail | undefined> {
        if (!this.client) {
            throw new Error('MCP client not connected');
        }
        this.touchIdleTimer();
        try {
            const result = await this.client.callTool(
                { name: 'show_dsc_resource', arguments: { type } },
                undefined,
                { timeout: CALL_TIMEOUT_MS },
            );
            if ((result as { isError?: boolean }).isError) {
                return undefined;
            }
            const payload = mcpToolPayload(result);
            return payload && typeof payload === 'object' ? (payload as McpResourceDetail) : undefined;
        } catch (error) {
            this.log.debug(`MCP show_dsc_resource failed for ${type}: ${error instanceof Error ? error.message : String(error)}`);
            return undefined;
        }
    }

    /** Returns cached parse results that already satisfy the requested `includeTokens` / `includeAst` flags. */
    getCachedExpressions(
        dscPath: string,
        expressions: string[],
        options: ParseExpressionOptions = {},
    ): Map<string, ExpressionParseResult> {
        const result = new Map<string, ExpressionParseResult>();
        if (this.cachePath !== dscPath) {
            return result;
        }
        const needTokens = options.includeTokens ?? true;
        const needAst = options.includeAst ?? false;
        for (const expression of expressions) {
            const cached = this.parseCache.get(expression);
            if (!cached) {
                continue;
            }
            const satisfied = !cached.result.isExpression
                || ((!needTokens || cached.hasTokens) && (!needAst || cached.hasAst));
            if (satisfied) {
                // Refresh LRU recency.
                this.parseCache.delete(expression);
                this.parseCache.set(expression, cached);
                result.set(expression, cached.result);
            }
        }
        return result;
    }

    private setCachedExpression(dscPath: string, expression: string, parsed: ExpressionParseResult, hasTokens: boolean, hasAst: boolean): void {
        if (this.cachePath !== dscPath) {
            this.parseCache.clear();
            this.cachePath = dscPath;
        }
        const existing = this.parseCache.get(expression);
        const merged: CachedParseEntry = existing
            ? {
                result: {
                    isExpression: parsed.isExpression,
                    valid: parsed.valid,
                    tokens: hasTokens ? parsed.tokens : existing.result.tokens,
                    ast: hasAst ? parsed.ast : existing.result.ast,
                    errors: parsed.errors,
                },
                hasTokens: existing.hasTokens || hasTokens,
                hasAst: existing.hasAst || hasAst,
            }
            : {
                result: parsed,
                hasTokens,
                hasAst,
            };

        this.parseCache.delete(expression);
        this.parseCache.set(expression, merged);
        while (this.parseCache.size > MAX_CACHE_ENTRIES) {
            const oldest = this.parseCache.keys().next().value;
            if (oldest === undefined) {
                break;
            }
            this.parseCache.delete(oldest);
        }
    }

    /**
     * Parses `expressions` via `dsc server`'s `parse_expression` tool, using cached entries and
     * returning any cached subset immediately when the server is still starting (while kicking
     * off a background connection that triggers `onDidConnect`).
     */
    async parseExpressions(
        dscPath: string,
        expressions: string[],
        options: ParseExpressionOptions = {},
    ): Promise<Map<string, ExpressionParseResult>> {
        const includeTokens = options.includeTokens ?? true;
        const includeAst = options.includeAst ?? false;
        const results = this.getCachedExpressions(dscPath, expressions, { includeTokens, includeAst });

        if (expressions.length === 0 || this.isParseExpressionUnsupported(dscPath) || this.isUnavailable(dscPath)) {
            return results;
        }

        const missing = expressions.filter(expression => !results.has(expression));
        if (missing.length === 0) {
            return results;
        }

        if (!this.isConnected(dscPath)) {
            this.startConnect(dscPath);
            return results;
        }

        const client = this.client;
        if (!client) {
            return results;
        }

        for (const batch of chunkExpressions(missing)) {
            if (options.signal?.aborted || !this.isConnected(dscPath)) {
                break;
            }
            this.touchIdleTimer();
            try {
                const raw = await client.callTool(
                    {
                        name: 'parse_expression',
                        arguments: {
                            expression: batch,
                            includeTokens,
                            includeAst,
                            offsetEncoding: 'utf16',
                        },
                    },
                    undefined,
                    { timeout: CALL_TIMEOUT_MS, signal: options.signal },
                );
                if ((raw as { isError?: boolean }).isError) {
                    const text = Array.isArray((raw as { content?: unknown[] }).content)
                        ? String(((raw as { content: { text?: unknown }[] }).content[0]?.text) ?? '')
                        : '';
                    if (/tool not found|unknown tool|method not found/i.test(text)) {
                        this.parseSupport.set(dscPath, 'unsupported');
                        this.log.debug('DSC server does not support parse_expression; falling back to built-in parser');
                    } else {
                        this.log.debug(`DSC server parse_expression returned error: ${text}`);
                    }
                    break;
                }

                const payload = mcpToolPayload(raw);
                const inner = isRecord(payload) && 'result' in payload ? payload.result : payload;
                const list: ExpressionParseResult[] | undefined = isRecord(inner) && Array.isArray(inner.results)
                    ? inner.results.filter(isParseResult)
                    : isParseResult(inner)
                        ? [inner]
                        : undefined;

                if (!list) {
                    this.log.debug('DSC server parse_expression returned unexpected payload');
                    break;
                }

                this.parseSupport.set(dscPath, 'supported');
                for (let i = 0; i < Math.min(batch.length, list.length); i++) {
                    const expr = batch[i];
                    const parsed = list[i];
                    this.setCachedExpression(dscPath, expr, parsed, includeTokens, includeAst);
                    results.set(expr, this.parseCache.get(expr)?.result ?? parsed);
                }
            } catch (error) {
                if (options.signal?.aborted) {
                    break;
                }
                if (isUnsupportedToolError(error)) {
                    this.parseSupport.set(dscPath, 'unsupported');
                    this.log.debug('DSC server does not support parse_expression; falling back to built-in parser');
                } else {
                    this.log.debug(`DSC server parse_expression failed: ${error instanceof Error ? error.message : String(error)}`);
                }
                break;
            }
        }

        return results;
    }

    async disconnect(): Promise<void> {
        this.clearIdleTimer();
        const client = this.client;
        const transport = this.transport;
        this.client = undefined;
        this.transport = undefined;
        this.connectedPath = undefined;
        if (client) {
            await client.close().catch(() => undefined);
        }
        if (transport) {
            await transport.close().catch(() => undefined);
        }
    }

    async dispose(): Promise<void> {
        this.disposed = true;
        this.connectListeners.clear();
        await this.disconnect();
    }
}
