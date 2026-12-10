// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { ExpressionParseResult, JsonSchema, Log, ServerExpressionToken, ServerParseError, ServerTokenKind } from '../types';
import { mcpToolPayload } from './parsers';

const CONNECT_TIMEOUT_MS = 15000;
const CALL_TIMEOUT_MS = 15000;
const PARSE_CALL_TIMEOUT_MS = 1500;
const PARSE_COOLDOWN_MS = 30 * 1000;
const UNAVAILABLE_COOLDOWN_MS = 60 * 1000;
const DEFAULT_IDLE_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_EXPRESSION_BYTES = 64 * 1024;
const MAX_BATCH_SIZE = 512;
const MAX_BATCH_BYTES = 1024 * 1024;
const MAX_CACHE_ENTRIES = 1024;

export type ServerSubcommand = 'server' | 'mcp';
export type TransportFactory = (dscPath: string, subcommand: ServerSubcommand) => Transport;
type FeatureSupport = 'unknown' | 'supported' | 'unsupported';
type ExpressionBackend = 'server' | 'local';

const VALID_TOKEN_KINDS = new Set<ServerTokenKind>([
    'bracket',
    'paren',
    'comma',
    'dot',
    'namespace',
    'function',
    'property',
    'string',
    'number',
    'boolean',
    'unknown',
]);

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

function isSpan(start: unknown, end: unknown, maxLen: number): boolean {
    return typeof start === 'number'
        && typeof end === 'number'
        && Number.isInteger(start)
        && Number.isInteger(end)
        && start >= 0
        && end >= start
        && end <= maxLen;
}

function sanitizeToken(raw: unknown, maxLen: number): ServerExpressionToken | undefined {
    if (!isRecord(raw) || typeof raw.kind !== 'string' || !VALID_TOKEN_KINDS.has(raw.kind as ServerTokenKind)) {
        return undefined;
    }
    if (!isSpan(raw.start, raw.end, maxLen) || raw.start === raw.end) {
        return undefined;
    }
    const token: ServerExpressionToken = {
        kind: raw.kind as ServerTokenKind,
        start: raw.start as number,
        end: raw.end as number,
    };
    if (typeof raw.outer === 'boolean') {
        token.outer = raw.outer;
    }
    if (typeof raw.callName === 'string') {
        token.callName = raw.callName;
    }
    if (typeof raw.argIndex === 'number' && Number.isInteger(raw.argIndex) && raw.argIndex >= 0) {
        token.argIndex = raw.argIndex;
    }
    return token;
}

function sanitizeError(raw: unknown, maxLen: number): ServerParseError | undefined {
    if (!isRecord(raw) || typeof raw.message !== 'string' || !isSpan(raw.start, raw.end, maxLen)) {
        return undefined;
    }
    const err: ServerParseError = {
        message: raw.message,
        start: raw.start as number,
        end: raw.end as number,
    };
    if (typeof raw.code === 'string' || raw.code === null) {
        err.code = raw.code;
    }
    return err;
}

function sanitizeParseResult(
    value: unknown,
    expressionLength: number,
    includeTokens: boolean,
    includeAst: boolean,
): ExpressionParseResult | undefined {
    if (!isRecord(value) || typeof value.isExpression !== 'boolean' || typeof value.valid !== 'boolean' || !Array.isArray(value.errors)) {
        return undefined;
    }
    if (includeTokens && value.tokens !== undefined && !Array.isArray(value.tokens)) {
        return undefined;
    }

    const errors: ServerParseError[] = [];
    for (const item of value.errors) {
        const sanitized = sanitizeError(item, expressionLength);
        if (!sanitized) {
            return undefined;
        }
        errors.push(sanitized);
    }

    let tokens: ServerExpressionToken[] | undefined;
    if (Array.isArray(value.tokens)) {
        tokens = [];
        for (const item of value.tokens) {
            const sanitized = sanitizeToken(item, expressionLength);
            if (!sanitized) {
                return undefined;
            }
            tokens.push(sanitized);
        }
    }

    let ast = undefined;
    if (includeAst && 'ast' in value) {
        if (value.ast !== null && (!isRecord(value.ast) || typeof value.ast.kind !== 'string')) {
            return undefined;
        }
        ast = value.ast as ExpressionParseResult['ast'];
    }

    return {
        isExpression: value.isExpression,
        valid: value.valid,
        tokens,
        ast,
        errors,
    };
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
    private pendingTransport: Transport | undefined;
    private connectedPath: string | undefined;
    private activeSubcommand: ServerSubcommand | undefined;
    private connectPromise: Promise<void> | undefined;
    private idleTimer: ReturnType<typeof setTimeout> | undefined;
    private disposed = false;
    private generation = 0;
    private intentionalCloses = new WeakSet<Transport>();

    private readonly subcommands = new Map<string, ServerSubcommand>();
    private readonly unavailableUntil = new Map<string, number>();
    private readonly parseCooldownUntil = new Map<string, number>();
    private readonly parseSupport = new Map<string, FeatureSupport>();
    private readonly parseCache = new Map<string, CachedParseEntry>();
    private cachePath: string | undefined;
    private lastBackendLog: string | undefined;
    private readonly connectListeners = new Set<() => void>();

    constructor(
        private readonly log: Log,
        private readonly idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS,
        private readonly transportFactory?: TransportFactory,
        private readonly parseTimeoutMs = PARSE_CALL_TIMEOUT_MS,
        private readonly parseCooldownMs = PARSE_COOLDOWN_MS,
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

    private logBackend(backend: ExpressionBackend, reason?: string): void {
        const key = `${backend}:${reason ?? ''}`;
        if (this.lastBackendLog === key) {
            return;
        }
        this.lastBackendLog = key;
        if (backend === 'server') {
            this.log.debug('Expression backend: dsc server parse_expression');
        } else {
            this.log.info(`Expression backend: local parser (${reason ?? 'server unavailable'})`);
        }
    }

    isConnected(dscPath?: string): boolean {
        return !!this.client && (!dscPath || this.connectedPath === dscPath);
    }

    isUnavailable(dscPath: string): boolean {
        const until = this.unavailableUntil.get(dscPath);
        if (until === undefined) {
            return false;
        }
        if (Date.now() >= until) {
            this.unavailableUntil.delete(dscPath);
            return false;
        }
        return true;
    }

    isParseExpressionUnsupported(dscPath: string): boolean {
        return this.parseSupport.get(dscPath) === 'unsupported';
    }

    private isParseCoolingDown(dscPath: string): boolean {
        const until = this.parseCooldownUntil.get(dscPath);
        if (until === undefined) {
            return false;
        }
        if (Date.now() >= until) {
            this.parseCooldownUntil.delete(dscPath);
            return false;
        }
        return true;
    }

    /** Clears cached capability flags and parsed expressions (e.g. after `dsc.path` or `dsc.refresh`). */
    reset(): void {
        this.generation++;
        this.unavailableUntil.clear();
        this.parseCooldownUntil.clear();
        this.parseSupport.clear();
        this.subcommands.clear();
        this.parseCache.clear();
        this.lastBackendLog = undefined;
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

        const run = async (): Promise<void> => {
            if (this.disposed) {
                throw new Error('DSC server bridge is disposed');
            }
            if (this.client && this.connectedPath === dscPath) {
                this.touchIdleTimer();
                return;
            }
            if (this.client && this.connectedPath !== dscPath) {
                await this.disconnect();
            }
            if (this.disposed) {
                throw new Error('DSC server bridge is disposed');
            }
            if (this.cachePath !== dscPath) {
                this.parseCache.clear();
                this.cachePath = dscPath;
            }
            await this.establishConnection(dscPath, this.generation);
        };

        const prior = this.connectPromise;
        const promise = (prior ? prior.catch(() => undefined).then(run) : run()).finally(() => {
            if (this.connectPromise === promise) {
                this.connectPromise = undefined;
            }
        });
        this.connectPromise = promise;
        return promise;
    }

    /** Starts connecting in the background without blocking callers; notifies `onDidConnect` on success. */
    startConnect(dscPath: string): void {
        if (this.disposed || this.isConnected(dscPath) || this.connectPromise || this.isUnavailable(dscPath)) {
            return;
        }
        void this.connect(dscPath).catch(() => undefined);
    }

    private async establishConnection(dscPath: string, gen: number): Promise<void> {
        const preferred = this.subcommands.get(dscPath);
        const candidates: ServerSubcommand[] = preferred
            ? [preferred, preferred === 'server' ? 'mcp' : 'server']
            : ['server', 'mcp'];
        let lastError: unknown;

        for (const subcommand of candidates) {
            if (this.disposed || gen !== this.generation) {
                throw new Error('DSC server connection cancelled');
            }
            try {
                await this.connectWithSubcommand(dscPath, subcommand, gen);
                this.subcommands.set(dscPath, subcommand);
                this.unavailableUntil.delete(dscPath);
                this.parseCooldownUntil.delete(dscPath);
                this.connectedPath = dscPath;
                this.activeSubcommand = subcommand;
                this.touchIdleTimer();
                if (!this.disposed && gen === this.generation) {
                    this.emitConnected();
                }
                return;
            } catch (error) {
                lastError = error;
                this.log.debug(`Connecting with \`dsc ${subcommand}\` failed: ${error instanceof Error ? error.message : String(error)}`);
            }
        }

        if (!this.disposed && gen === this.generation) {
            this.connectedPath = undefined;
            this.activeSubcommand = undefined;
            this.unavailableUntil.set(dscPath, Date.now() + UNAVAILABLE_COOLDOWN_MS);
            const message = lastError instanceof Error ? lastError.message : String(lastError ?? 'unknown error');
            this.log.info(`Could not start DSC server (${dscPath} via ${candidates.join(', ')}): ${message}`);
        }
        throw lastError instanceof Error ? lastError : new Error(String(lastError ?? 'Failed to connect to DSC server'));
    }

    private async connectWithSubcommand(dscPath: string, subcommand: ServerSubcommand, gen: number): Promise<void> {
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
        this.pendingTransport = transport;
        const client = new Client({ name: 'vscode-dsc-completion', version: '1.0.0' }, { capabilities: {} });
        try {
            // A dsc without the server exits at once, which fails the handshake immediately; the
            // timeout covers one that starts but never answers.
            await client.connect(transport, { timeout: CONNECT_TIMEOUT_MS });
        } catch (error) {
            if (this.pendingTransport === transport) {
                this.pendingTransport = undefined;
            }
            this.intentionalCloses.add(transport);
            await transport.close().catch(() => undefined);
            throw error;
        }
        if (this.pendingTransport === transport) {
            this.pendingTransport = undefined;
        }
        if (this.disposed || gen !== this.generation) {
            this.intentionalCloses.add(transport);
            await client.close().catch(() => undefined);
            await transport.close().catch(() => undefined);
            throw new Error('DSC server connection cancelled');
        }
        const prevOnClose = transport.onclose;
        transport.onclose = () => {
            prevOnClose?.();
            const intentional = this.intentionalCloses.has(transport);
            if (this.transport === transport) {
                const sub = this.activeSubcommand ?? subcommand;
                this.clearIdleTimer();
                this.client = undefined;
                this.transport = undefined;
                this.connectedPath = undefined;
                this.activeSubcommand = undefined;
                if (!intentional && !this.disposed) {
                    this.log.warn(`DSC server (${sub}) exited unexpectedly; future requests will reconnect or use local fallback`);
                }
            }
        };
        const prevOnError = transport.onerror;
        transport.onerror = error => {
            prevOnError?.(error);
            if (!this.intentionalCloses.has(transport)) {
                this.log.debug(`DSC server transport error: ${error.message}`);
            }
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

        if (expressions.length === 0) {
            return results;
        }
        if (this.isParseExpressionUnsupported(dscPath)) {
            this.logBackend('local', 'parse_expression not supported by installed dsc');
            return results;
        }
        if (this.isUnavailable(dscPath)) {
            this.logBackend('local', 'dsc server temporarily unavailable');
            return results;
        }
        if (this.isParseCoolingDown(dscPath)) {
            this.logBackend('local', 'parse_expression in cooldown after timeout/error');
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

        const batches = chunkExpressions(missing);
        for (let batchIndex = 0; batchIndex < batches.length; batchIndex++) {
            const batch = batches[batchIndex];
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
                    { timeout: this.parseTimeoutMs, signal: options.signal },
                );
                if ((raw as { isError?: boolean }).isError) {
                    const text = Array.isArray((raw as { content?: unknown[] }).content)
                        ? String(((raw as { content: { text?: unknown }[] }).content[0]?.text) ?? '')
                        : '';
                    if (/tool not found|unknown tool|method not found/i.test(text)) {
                        this.parseSupport.set(dscPath, 'unsupported');
                        this.logBackend('local', 'parse_expression not supported by installed dsc');
                    } else {
                        if (this.parseCooldownMs > 0) {
                            this.parseCooldownUntil.set(dscPath, Date.now() + this.parseCooldownMs);
                        }
                        this.logBackend('local', `batch ${batchIndex + 1}/${batches.length} (size ${batch.length}) returned tool error: ${text}`);
                    }
                    break;
                }

                const payload = mcpToolPayload(raw);
                const inner = isRecord(payload) && 'result' in payload ? payload.result : payload;
                let rawList: unknown[] | undefined;
                if (isRecord(inner) && Array.isArray(inner.results)) {
                    rawList = inner.results;
                } else if (batch.length === 1 && isRecord(inner)) {
                    rawList = [inner];
                }

                if (!rawList) {
                    if (this.parseCooldownMs > 0) {
                        this.parseCooldownUntil.set(dscPath, Date.now() + this.parseCooldownMs);
                    }
                    this.logBackend('local', `batch ${batchIndex + 1}/${batches.length} (size ${batch.length}) returned unexpected payload`);
                    break;
                }

                this.parseSupport.set(dscPath, 'supported');
                this.parseCooldownUntil.delete(dscPath);
                let accepted = 0;
                const count = Math.min(batch.length, rawList.length);
                for (let i = 0; i < count; i++) {
                    const expr = batch[i];
                    const parsed = sanitizeParseResult(rawList[i], expr.length, includeTokens, includeAst);
                    if (!parsed) {
                        continue;
                    }
                    this.setCachedExpression(dscPath, expr, parsed, includeTokens, includeAst);
                    results.set(expr, this.parseCache.get(expr)?.result ?? parsed);
                    accepted++;
                }
                if (accepted === batch.length && rawList.length === batch.length) {
                    this.logBackend('server');
                } else {
                    this.log.debug(`DSC server parse_expression batch ${batchIndex + 1}/${batches.length}: ${accepted}/${batch.length} accepted, remaining use local fallback`);
                }
            } catch (error) {
                if (options.signal?.aborted) {
                    break;
                }
                if (isUnsupportedToolError(error)) {
                    this.parseSupport.set(dscPath, 'unsupported');
                    this.logBackend('local', 'parse_expression not supported by installed dsc');
                } else {
                    if (this.parseCooldownMs > 0) {
                        this.parseCooldownUntil.set(dscPath, Date.now() + this.parseCooldownMs);
                    }
                    const message = error instanceof Error ? error.message : String(error);
                    this.logBackend('local', `batch ${batchIndex + 1}/${batches.length} (size ${batch.length}) failed: ${message}`);
                }
                break;
            }
        }

        return results;
    }

    async disconnect(): Promise<void> {
        this.generation++;
        this.clearIdleTimer();
        const client = this.client;
        const transport = this.transport;
        const pending = this.pendingTransport;
        this.client = undefined;
        this.transport = undefined;
        this.pendingTransport = undefined;
        this.connectedPath = undefined;
        this.activeSubcommand = undefined;
        if (transport) {
            this.intentionalCloses.add(transport);
        }
        if (pending) {
            this.intentionalCloses.add(pending);
        }
        if (client) {
            await client.close().catch(() => undefined);
        }
        if (transport) {
            await transport.close().catch(() => undefined);
        }
        if (pending && pending !== transport) {
            await pending.close().catch(() => undefined);
        }
    }

    async dispose(): Promise<void> {
        this.disposed = true;
        this.connectListeners.clear();
        await this.disconnect();
    }
}
