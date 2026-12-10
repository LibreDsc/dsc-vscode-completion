// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import * as assert from 'assert';
import { describe, it } from 'mocha';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { DscMcpBridge, ServerSubcommand } from '../src/discovery/mcpBridge';
import { ExpressionParseResult, Log } from '../src/types';

const quiet: Log = { trace: () => undefined, debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined };

interface FakeServerOptions {
    failServer?: boolean;
    failMcp?: boolean;
    supportParseExpression?: boolean;
    handshakeDelayMs?: number;
    parseDelayMs?: number;
    customParsePayload?: (args: Record<string, unknown>) => unknown;
    onCall?: (name: string, args: Record<string, unknown>) => void;
    onClose?: (subcommand: ServerSubcommand) => void;
}

function createFakeTransport(options: FakeServerOptions = {}): {
    subcommandsTried: ServerSubcommand[];
    closedCount: () => number;
    factory: (dscPath: string, subcommand: ServerSubcommand) => Transport;
} {
    const subcommandsTried: ServerSubcommand[] = [];
    let closed = 0;

    const factory = (_dscPath: string, subcommand: ServerSubcommand): Transport => {
        subcommandsTried.push(subcommand);
        const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
        const prevClose = serverTransport.onclose;
        serverTransport.onclose = () => {
            closed++;
            options.onClose?.(subcommand);
            prevClose?.();
        };

        serverTransport.onmessage = message => {
            if (!('method' in message) || !('id' in message)) {
                return;
            }
            const id = message.id;
            if (message.method === 'initialize') {
                const replyInit = () => {
                    if ((subcommand === 'server' && options.failServer) || (subcommand === 'mcp' && options.failMcp)) {
                        void serverTransport.close();
                        return;
                    }
                    void serverTransport.send({
                        jsonrpc: '2.0',
                        id,
                        result: {
                            protocolVersion: '2024-11-05',
                            capabilities: { tools: {} },
                            serverInfo: { name: 'fake-dsc', version: '3.5.0' },
                        },
                    });
                };
                if (options.handshakeDelayMs) {
                    setTimeout(replyInit, options.handshakeDelayMs);
                } else {
                    replyInit();
                }
                return;
            }
            if (message.method === 'tools/call') {
                const params = (message.params ?? {}) as { name?: string; arguments?: Record<string, unknown> };
                const name = params.name ?? '';
                const args = params.arguments ?? {};
                options.onCall?.(name, args);

                if (name === 'show_dsc_resource') {
                    void serverTransport.send({
                        jsonrpc: '2.0',
                        id,
                        result: {
                            isError: false,
                            structuredContent: {
                                type: args.type,
                                schema: { type: 'object', properties: { keyPath: { type: 'string' } } },
                            },
                        },
                    });
                    return;
                }

                if (name === 'parse_expression') {
                    const replyParse = () => {
                        if (options.supportParseExpression === false) {
                            void serverTransport.send({
                                jsonrpc: '2.0',
                                id,
                                error: { code: -32602, message: 'tool not found' },
                            });
                            return;
                        }
                        if (options.customParsePayload) {
                            void serverTransport.send({
                                jsonrpc: '2.0',
                                id,
                                result: {
                                    isError: false,
                                    structuredContent: { result: options.customParsePayload(args) },
                                },
                            });
                            return;
                        }
                        const input = Array.isArray(args.expression) ? (args.expression as string[]) : [String(args.expression ?? '')];
                        const includeTokens = args.includeTokens !== false;
                        const includeAst = args.includeAst === true;
                        const results: ExpressionParseResult[] = input.map(expr => {
                            const isExpr = expr.startsWith('[') && !expr.startsWith('[[');
                            return {
                                isExpression: isExpr,
                                valid: true,
                                tokens: includeTokens
                                    ? (isExpr ? [{ kind: 'bracket', outer: true, start: 0, end: 1 }] : [])
                                    : undefined,
                                ast: includeAst
                                    ? (isExpr ? { kind: 'call', namespace: null, name: 'utcNow', nameSpan: { start: 1, end: 7 }, args: [], start: 1, end: 9 } : null)
                                    : undefined,
                                errors: [],
                            };
                        });
                        const resultValue = Array.isArray(args.expression) ? { results } : results[0];
                        void serverTransport.send({
                            jsonrpc: '2.0',
                            id,
                            result: {
                                isError: false,
                                structuredContent: { result: resultValue },
                            },
                        });
                    };
                    if (options.parseDelayMs) {
                        setTimeout(replyParse, options.parseDelayMs);
                    } else {
                        replyParse();
                    }
                    return;
                }
            }
        };

        void serverTransport.start();
        return clientTransport;
    };

    return { subcommandsTried, closedCount: () => closed, factory };
}

describe('DscMcpBridge', () => {
    it('prefers `dsc server` and falls back to `dsc mcp` when `server` fails', async () => {
        const fake = createFakeTransport({ failServer: true });
        const bridge = new DscMcpBridge(quiet, 60000, fake.factory);
        try {
            await bridge.connect('/fake/dsc');
            assert.deepStrictEqual(fake.subcommandsTried, ['server', 'mcp']);
            assert.strictEqual(bridge.isConnected('/fake/dsc'), true);
            const detail = await bridge.showResource('Microsoft.Windows/Registry');
            assert.ok(detail?.schema);
        } finally {
            await bridge.dispose();
        }
    });

    it('uses non-blocking cold start with onDidConnect notification, batching, and cache merging', async () => {
        const calls: { name: string; args: Record<string, unknown> }[] = [];
        const fake = createFakeTransport({ onCall: (name, args) => calls.push({ name, args }) });
        const bridge = new DscMcpBridge(quiet, 60000, fake.factory);

        try {
            let connectedEvents = 0;
            const connectedPromise = new Promise<void>(resolve => {
                bridge.onDidConnect(() => {
                    connectedEvents++;
                    resolve();
                });
            });

            // Cold start returns immediately with empty map while connecting in the background.
            const cold = await bridge.parseExpressions('/fake/dsc', ['[utcNow()]'], { includeTokens: true, includeAst: false });
            assert.strictEqual(cold.size, 0);
            assert.strictEqual(calls.length, 0);

            await connectedPromise;
            assert.strictEqual(connectedEvents, 1);

            // Token request populates token cache.
            const tokenMap = await bridge.parseExpressions('/fake/dsc', ['[utcNow()]', 'plain'], { includeTokens: true, includeAst: false });
            assert.strictEqual(tokenMap.get('[utcNow()]')?.tokens?.length, 1);
            assert.strictEqual(tokenMap.get('plain')?.isExpression, false);
            assert.strictEqual(calls.length, 1);

            // Subsequent token request hits cache with zero server calls.
            await bridge.parseExpressions('/fake/dsc', ['[utcNow()]', 'plain'], { includeTokens: true, includeAst: false });
            assert.strictEqual(calls.length, 1);

            // AST request for `[utcNow()]` fetches AST (skipping `'plain'` which is non-expression) and merges with cached tokens.
            const astMap = await bridge.parseExpressions('/fake/dsc', ['[utcNow()]', 'plain'], { includeTokens: false, includeAst: true });
            assert.strictEqual(calls.length, 2);
            assert.deepStrictEqual(calls[1].args.expression, ['[utcNow()]']);
            assert.strictEqual(astMap.get('[utcNow()]')?.ast?.kind, 'call');
            assert.strictEqual(astMap.get('[utcNow()]')?.tokens?.length, 1);
        } finally {
            await bridge.dispose();
        }
    });

    it('chunks batches larger than 512 expressions', async () => {
        const batchSizes: number[] = [];
        const fake = createFakeTransport({
            onCall: (name, args) => {
                if (name === 'parse_expression' && Array.isArray(args.expression)) {
                    batchSizes.push(args.expression.length);
                }
            },
        });
        const bridge = new DscMcpBridge(quiet, 60000, fake.factory);
        try {
            await bridge.connect('/fake/dsc');
            const inputs = Array.from({ length: 520 }, (_, i) => `[utcNow(${i})]`);
            const results = await bridge.parseExpressions('/fake/dsc', inputs, { includeTokens: true, includeAst: false });
            assert.strictEqual(results.size, 520);
            assert.deepStrictEqual(batchSizes, [512, 8]);
        } finally {
            await bridge.dispose();
        }
    });

    it('marks parse_expression unsupported on -32602 tool-not-found and stops retrying', async () => {
        let parseCalls = 0;
        const fake = createFakeTransport({
            supportParseExpression: false,
            onCall: name => {
                if (name === 'parse_expression') {
                    parseCalls++;
                }
            },
        });
        const bridge = new DscMcpBridge(quiet, 60000, fake.factory);
        try {
            await bridge.connect('/fake/dsc');
            const first = await bridge.parseExpressions('/fake/dsc', ['[utcNow()]']);
            assert.strictEqual(first.size, 0);
            assert.strictEqual(bridge.isParseExpressionUnsupported('/fake/dsc'), true);
            const second = await bridge.parseExpressions('/fake/dsc', ['[utcNow()]']);
            assert.strictEqual(second.size, 0);
            assert.strictEqual(parseCalls, 1);
        } finally {
            await bridge.dispose();
        }
    });

    it('disposes idle connection after timeout while keeping cached parse results and reconnects on demand', async () => {
        const fake = createFakeTransport();
        const bridge = new DscMcpBridge(quiet, 40, fake.factory);
        try {
            await bridge.connect('/fake/dsc');
            assert.strictEqual(bridge.isConnected('/fake/dsc'), true);
            const res = await bridge.parseExpressions('/fake/dsc', ['[utcNow()]'], { includeTokens: true });
            assert.strictEqual(res.size, 1);

            await new Promise(resolve => setTimeout(resolve, 100));
            assert.strictEqual(bridge.isConnected('/fake/dsc'), false);

            // Cached expression still resolves immediately even while disconnected.
            const cachedAfterIdle = await bridge.parseExpressions('/fake/dsc', ['[utcNow()]'], { includeTokens: true });
            assert.strictEqual(cachedAfterIdle.size, 1);
            assert.strictEqual(bridge.isConnected('/fake/dsc'), false);

            // New uncached expression triggers reconnect.
            const reconnected = new Promise<void>(resolve => bridge.onDidConnect(resolve));
            const miss = await bridge.parseExpressions('/fake/dsc', ['[true()]'], { includeTokens: true });
            assert.strictEqual(miss.size, 0);
            await reconnected;
            assert.strictEqual(bridge.isConnected('/fake/dsc'), true);
        } finally {
            await bridge.dispose();
        }
    });

    it('closes pending handshakes if disposed mid-connect', async () => {
        const fake = createFakeTransport({ handshakeDelayMs: 60 });
        const bridge = new DscMcpBridge(quiet, 60000, fake.factory);
        const pending = bridge.connect('/fake/dsc');
        await new Promise(resolve => setTimeout(resolve, 15));
        await bridge.dispose();
        await assert.rejects(pending, /disposed|cancelled/i);
        await new Promise(resolve => setTimeout(resolve, 80));
        assert.strictEqual(bridge.isConnected('/fake/dsc'), false);
        assert.ok(fake.closedCount() >= 1);
    });

    it('switches to `server` when cached `mcp` fails after an in-place DSC upgrade', async () => {
        let upgraded = false;
        const fake = createFakeTransport({
            get failServer() {
                return !upgraded;
            },
            get failMcp() {
                return upgraded;
            },
        });
        const bridge = new DscMcpBridge(quiet, 60000, fake.factory);
        try {
            await bridge.connect('/fake/dsc');
            assert.deepStrictEqual(fake.subcommandsTried, ['server', 'mcp']);
            await bridge.disconnect();

            upgraded = true;
            await bridge.connect('/fake/dsc');
            assert.deepStrictEqual(fake.subcommandsTried, ['server', 'mcp', 'mcp', 'server']);
            assert.strictEqual(bridge.isConnected('/fake/dsc'), true);
        } finally {
            await bridge.dispose();
        }
    });

    it('chunks batches by 1 MiB byte budget and skips expressions larger than 64 KiB', async () => {
        const batches: number[][] = [];
        const fake = createFakeTransport({
            onCall: (name, args) => {
                if (name === 'parse_expression' && Array.isArray(args.expression)) {
                    batches.push(args.expression.map(e => Buffer.byteLength(String(e), 'utf8')));
                }
            },
        });
        const bridge = new DscMcpBridge(quiet, 60000, fake.factory);
        try {
            await bridge.connect('/fake/dsc');
            const oversized = `[concat('${'x'.repeat(65 * 1024)}')]`;
            const medium = (i: number) => `[concat('${String(i).padStart(4, '0')}${'a'.repeat(40 * 1024)}')]`;
            const inputs = [oversized, ...Array.from({ length: 30 }, (_, i) => medium(i))];
            const results = await bridge.parseExpressions('/fake/dsc', inputs, { includeTokens: true });
            assert.strictEqual(results.has(oversized), false);
            assert.strictEqual(results.size, 30);
            assert.strictEqual(batches.length, 2);
            assert.ok(batches[0].reduce((a, b) => a + b, 0) <= 1024 * 1024);
        } finally {
            await bridge.dispose();
        }
    });

    it('preserves batch alignment and rejects out-of-bounds tokens on malformed server results', async () => {
        const fake = createFakeTransport({
            customParsePayload: () => ({
                results: [
                    { isExpression: true, valid: true, tokens: [{ kind: 'bracket', start: 0, end: 999 }], errors: [] },
                    { isExpression: true, valid: true, tokens: [{ kind: 'bracket', outer: true, start: 0, end: 1 }], errors: [] },
                ],
            }),
        });
        const bridge = new DscMcpBridge(quiet, 60000, fake.factory);
        try {
            await bridge.connect('/fake/dsc');
            const results = await bridge.parseExpressions('/fake/dsc', ['[a()]', '[b()]'], { includeTokens: true });
            assert.strictEqual(results.has('[a()]'), false);
            assert.strictEqual(results.get('[b()]')?.tokens?.[0].start, 0);
        } finally {
            await bridge.dispose();
        }
    });

    it('falls back quickly when parse_expression stalls and cools down before retrying', async () => {
        let parseCalls = 0;
        let delayMs = 250;
        const fake = createFakeTransport({
            get parseDelayMs() {
                return delayMs;
            },
            onCall: name => {
                if (name === 'parse_expression') {
                    parseCalls++;
                }
            },
        });
        const bridge = new DscMcpBridge(quiet, 60000, fake.factory, 50, 80);
        try {
            await bridge.connect('/fake/dsc');
            const first = await bridge.parseExpressions('/fake/dsc', ['[utcNow()]'], { includeTokens: true });
            assert.strictEqual(first.size, 0);
            assert.strictEqual(parseCalls, 1);

            // During cooldown, consecutive edits skip calling the server immediately.
            const started = Date.now();
            const duringCooldown = await bridge.parseExpressions('/fake/dsc', ['[true()]'], { includeTokens: true });
            assert.strictEqual(duringCooldown.size, 0);
            assert.strictEqual(parseCalls, 1);
            assert.ok(Date.now() - started < 40);

            // Once cooldown expires and the server is responsive again, calls resume.
            delayMs = 0;
            await new Promise(resolve => setTimeout(resolve, 100));
            const recovered = await bridge.parseExpressions('/fake/dsc', ['[true()]'], { includeTokens: true });
            assert.strictEqual(recovered.size, 1);
            assert.strictEqual(parseCalls, 2);
        } finally {
            await bridge.dispose();
        }
    });
});
