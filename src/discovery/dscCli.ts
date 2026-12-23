// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import { ChildProcess, spawn } from 'child_process';
import { normalizeFunction } from '../data/functions';
import { DscFunction, JsonSchema, Log } from '../types';
import { helpListsCommand, parseJsonLines, parseVersion } from './parsers';

export interface RunOptions {
    /** Text to write to the process's standard input. */
    input?: string;
    cwd?: string;
    /** Milliseconds before the process is killed. */
    timeout?: number;
    signal?: AbortSignal;
    /** Called for every line dsc writes to standard error (its trace messages). */
    onStderr?: (line: string) => void;
    /** What to write to the log in place of the arguments, when those hold a value that must stay out of it. */
    shownArgs?: string[];
}

export interface RunResult {
    stdout: string;
    stderr: string;
    code: number | null;
    timedOut: boolean;
}

/** Something that knows where the dsc executable is. */
export interface DscPathSource {
    find(): string | undefined;
}

/** How long {@link DscCli.dispose} waits for the processes it stopped to be gone. */
const DISPOSE_TIMEOUT_MS = 2000;

/** Thin wrapper around the dsc command line. */
export class DscCli {
    /** The dsc processes that are running now. */
    private readonly children = new Set<ChildProcess>();
    private disposed = false;

    constructor(
        private readonly locator: DscPathSource,
        private readonly log: Log,
    ) {}

    run(args: string[], options: RunOptions = {}): Promise<RunResult> {
        return new Promise<RunResult>((resolve, reject) => {
            const dscPath = this.locator.find();
            if (!dscPath) {
                reject(new Error('The dsc executable was not found.'));
                return;
            }
            if (options.signal?.aborted || this.disposed) {
                reject(new Error('Cancelled'));
                return;
            }

            this.log.debug(`Running: dsc ${(options.shownArgs ?? args).join(' ')}`);
            const child = spawn(dscPath, args, { cwd: options.cwd, env: process.env, windowsHide: true });
            this.children.add(child);
            const stdout: Buffer[] = [];
            let stderr = '';
            let pendingLine = '';
            let timedOut = false;
            let settled = false;

            const timer = options.timeout
                ? setTimeout(() => {
                    timedOut = true;
                    child.kill();
                }, options.timeout)
                : undefined;
            const onAbort = (): void => {
                child.kill();
            };
            options.signal?.addEventListener('abort', onAbort);

            const finish = (action: () => void): void => {
                if (settled) {
                    return;
                }
                settled = true;
                this.children.delete(child);
                if (timer) {
                    clearTimeout(timer);
                }
                options.signal?.removeEventListener('abort', onAbort);
                action();
            };

            child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
            child.stderr.on('data', (chunk: Buffer) => {
                const textChunk = chunk.toString('utf-8');
                stderr += textChunk;
                if (options.onStderr) {
                    const lines = (pendingLine + textChunk).split(/\r?\n/);
                    pendingLine = lines.pop() ?? '';
                    lines.filter(line => line.length > 0).forEach(options.onStderr);
                }
            });
            child.on('error', error => finish(() => reject(error)));
            child.on('close', code => finish(() => {
                if (options.onStderr && pendingLine) {
                    options.onStderr(pendingLine);
                }
                if (options.signal?.aborted) {
                    reject(new Error('Cancelled'));
                    return;
                }
                resolve({ stdout: Buffer.concat(stdout).toString('utf-8'), stderr, code, timedOut });
            }));

            // Always close stdin so dsc never waits for input that isn't coming.
            child.stdin.on('error', () => undefined);
            child.stdin.end(options.input ?? '');
        });
    }

    /**
     * Stops every dsc process that is still running and resolves when they are gone, or after a
     * short while when one doesn't go. Nothing is started afterwards. Without this, a process that
     * outlives whoever started it runs on with nobody to read its answer or to time it out.
     */
    dispose(): Promise<void> {
        this.disposed = true;
        const running = [...this.children];
        if (running.length === 0) {
            return Promise.resolve();
        }
        return new Promise<void>(resolve => {
            let left = running.length;
            const timer = setTimeout(resolve, DISPOSE_TIMEOUT_MS);
            for (const child of running) {
                child.once('close', () => {
                    if (--left === 0) {
                        clearTimeout(timer);
                        resolve();
                    }
                });
                child.kill();
            }
        });
    }

    private async query(args: string[], timeout: number): Promise<RunResult | undefined> {
        try {
            const result = await this.run(args, { timeout, onStderr: line => this.log.trace(line) });
            if (result.timedOut) {
                this.log.warn(`dsc ${args.join(' ')} timed out after ${Math.round(timeout / 1000)}s`);
            }
            return result;
        } catch (error) {
            this.log.error(`Failed to run dsc ${args.join(' ')}`, error);
            return undefined;
        }
    }

    async version(): Promise<string | undefined> {
        const result = await this.query(['--version'], 15000);
        return result ? parseVersion(result.stdout) : undefined;
    }

    /** Whether this dsc can work a configuration document out without invoking resources (`dsc config resolve`). */
    async supportsConfigResolve(): Promise<boolean> {
        const result = await this.query(['config', '--help'], 15000);
        return !!result && result.code === 0 && helpListsCommand(result.stdout, 'resolve');
    }

    /**
     * Lists resources as raw objects. Without an adapter this returns the resources and adapters
     * dsc finds from manifests; with one it asks that adapter for the resources it can invoke.
     * Returns undefined when the command could not be run at all.
     */
    async listResources(adapter?: string, timeout = 60000): Promise<unknown[] | undefined> {
        const args = ['resource', 'list'];
        if (adapter) {
            args.push('--adapter', adapter);
        }
        args.push('--output-format', 'json');
        const result = await this.query(args, timeout);
        if (!result) {
            return undefined;
        }
        const items = parseJsonLines(result.stdout);
        if (items.length === 0 && result.code !== 0) {
            this.log.warn(`dsc ${args.join(' ')} exited with code ${result.code}: ${result.stderr.trim().split(/\r?\n/).pop() ?? ''}`);
            return undefined;
        }
        return items;
    }

    async resourceSchema(type: string, timeout = 60000): Promise<JsonSchema | undefined> {
        const result = await this.query(['resource', 'schema', '--resource', type, '--output-format', 'json'], timeout);
        if (!result || result.code !== 0) {
            return undefined;
        }
        try {
            const schema = JSON.parse(result.stdout);
            return schema && typeof schema === 'object' && !Array.isArray(schema) ? (schema as JsonSchema) : undefined;
        } catch {
            this.log.debug(`dsc resource schema for ${type} did not return JSON`);
            return undefined;
        }
    }

    /** Functions usable in expressions, or undefined when this dsc has no `function list` command. */
    async listFunctions(): Promise<DscFunction[] | undefined> {
        const result = await this.query(['function', 'list', '--output-format', 'json'], 30000);
        if (!result || result.code !== 0) {
            return undefined;
        }
        const functions = parseJsonLines(result.stdout)
            .map(normalizeFunction)
            .filter((fn): fn is DscFunction => !!fn);
        return functions.length > 0 ? functions : undefined;
    }

    /** The JSON schema of configuration documents for the installed dsc. */
    async configSchema(): Promise<JsonSchema | undefined> {
        const result = await this.query(['schema', '--type', 'configuration', '--output-format', 'json'], 30000);
        if (!result || result.code !== 0) {
            return undefined;
        }
        try {
            const schema = JSON.parse(result.stdout);
            return schema && typeof schema === 'object' && !Array.isArray(schema) ? (schema as JsonSchema) : undefined;
        } catch {
            return undefined;
        }
    }
}
