// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { JsonSchema, Log } from '../types';
import { mcpToolPayload } from './parsers';

const CONNECT_TIMEOUT_MS = 15000;

export interface McpResourceDetail {
    type: string;
    kind?: string;
    version?: string;
    capabilities?: string[];
    description?: string;
    author?: string;
    schema?: JsonSchema | null;
}

/**
 * Client for the MCP server built into dsc (`dsc mcp`). One server process answers many schema
 * requests, which is much faster than starting `dsc resource schema` once per resource.
 */
export class DscMcpBridge {
    private client: Client | undefined;
    private transport: StdioClientTransport | undefined;

    constructor(private readonly log: Log) {}

    async connect(dscPath: string): Promise<void> {
        if (this.client) {
            return;
        }
        this.log.debug(`Connecting to the DSC MCP server: ${dscPath} mcp`);
        const transport = new StdioClientTransport({
            command: dscPath,
            args: ['--trace-format', 'plaintext', 'mcp'],
            // dsc needs the full environment, PSModulePath in particular.
            env: process.env as Record<string, string>,
            // Keep the server's trace output out of the extension host's own stderr.
            stderr: 'pipe',
        });
        transport.stderr?.on('data', (chunk: Buffer) => this.log.trace(chunk.toString('utf-8').trimEnd()));
        const client = new Client({ name: 'vscode-dsc-completion', version: '1.0.0' }, { capabilities: {} });
        try {
            // A dsc without the server exits at once, which fails the handshake immediately; the
            // timeout covers one that starts but never answers.
            await client.connect(transport, { timeout: CONNECT_TIMEOUT_MS });
        } catch (error) {
            await transport.close().catch(() => undefined);
            throw error;
        }
        this.client = client;
        this.transport = transport;
        this.log.debug('Connected to the DSC MCP server');
    }

    isConnected(): boolean {
        return !!this.client;
    }

    /** Details of a resource including its schema; undefined when the server can't provide them. */
    async showResource(type: string): Promise<McpResourceDetail | undefined> {
        if (!this.client) {
            throw new Error('MCP client not connected');
        }
        try {
            const result = await this.client.callTool({ name: 'show_dsc_resource', arguments: { type } });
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

    async dispose(): Promise<void> {
        const client = this.client;
        const transport = this.transport;
        this.client = undefined;
        this.transport = undefined;
        if (client) {
            await client.close().catch(() => undefined);
        }
        if (transport) {
            await transport.close().catch(() => undefined);
        }
    }
}
