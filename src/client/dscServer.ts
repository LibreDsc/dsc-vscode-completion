// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import * as path from 'path';
import * as vscode from 'vscode';
import { ExecuteCommandRequest, LanguageClient, LanguageClientOptions, ServerOptions, TransportKind } from 'vscode-languageclient/node';
import { DOCUMENT_SELECTOR, settingsSection } from '../config';
import { Logger } from '../logger';
import {
    DscInitializationOptions,
    LOG_NOTIFICATION,
    LogParams,
    RUN_CONTEXT_REQUEST,
    RunContextParams,
    RunContextResult,
    SERVER_COMMANDS,
    STATUS_NOTIFICATION,
    ServerStatus,
} from '../protocol';

const IDLE_STATUS: ServerStatus = { state: 'idle', canResolve: false, resourceCount: 0, adaptedCount: 0, functionCount: 0 };

/** The port the server listens on for a debugger when the extension itself is being debugged. */
const DEBUG_PORT = 6009;

/**
 * The extension's side of the DSC language server. The server provides the suggestions, checks,
 * hover and the rest; this class starts it, and passes on what the extension's own commands need
 * to know about the dsc installation.
 */
export class DscServer implements vscode.Disposable {
    private readonly serverModule: string;
    private readonly version: string;
    private readonly changed = new vscode.EventEmitter<void>();
    private current: ServerStatus = IDLE_STATUS;
    /** The client, once the server it talks to is up. A start that failed leaves nothing here. */
    private starting: Promise<LanguageClient> | undefined;
    private stopping: Promise<void> | undefined;

    /** Fires when {@link status} changed. */
    readonly onDidChangeStatus = this.changed.event;

    constructor(context: vscode.ExtensionContext, private readonly log: Logger) {
        this.serverModule = context.asAbsolutePath(path.join('out', 'server.js'));
        this.version = String(context.extension.packageJSON.version ?? '');
    }

    private createClient(): LanguageClient {
        const module = this.serverModule;
        // The server reports this as its version; the extension and its server are released together.
        const env = { ...process.env, DSC_LANGUAGE_SERVER_VERSION: this.version };
        const serverOptions: ServerOptions = {
            run: { module, transport: TransportKind.ipc, options: { env } },
            debug: { module, transport: TransportKind.ipc, options: { env, execArgv: ['--nolazy', `--inspect=${DEBUG_PORT}`] } },
        };
        const clientOptions: LanguageClientOptions = {
            documentSelector: DOCUMENT_SELECTOR,
            outputChannel: this.log.channel,
            initializationOptions: (): DscInitializationOptions => ({
                settings: settingsSection(),
                runCommands: true,
                refreshCommand: 'dsc.refresh',
                retriggerCommand: 'editor.action.triggerSuggest',
                logNotifications: true,
                // package.json tells VS Code how to color the server's own token types; with the
                // standard ones the outer brackets of an expression would lose their own color.
                expressionTokenTypes: true,
            }),
        };
        const client = new LanguageClient('dsc', 'Microsoft DSC', serverOptions, clientOptions);
        client.onNotification(STATUS_NOTIFICATION, (status: ServerStatus) => this.setStatus(status));
        client.onNotification(LOG_NOTIFICATION, (params: LogParams) => this.log.write(params.level, params.message));
        return client;
    }

    /** What the server last reported about the dsc installation. */
    get status(): ServerStatus {
        return this.current;
    }

    private setStatus(status: ServerStatus): void {
        this.current = status;
        this.changed.fire();
    }

    /**
     * Starts the server, the first time it is called. The extension is activated for every YAML and
     * JSON file, so the server is only started once a configuration document is in play. After a
     * start that failed, the next call tries again.
     */
    async start(): Promise<void> {
        await this.running();
    }

    /** The client of the running server; starts the server when that hasn't happened yet. */
    private running(): Promise<LanguageClient> {
        if (this.stopping) {
            return Promise.reject(new Error('The DSC language server was stopped.'));
        }
        if (!this.starting) {
            this.log.info('Starting the DSC language server');
            const client = this.createClient();
            const starting: Promise<LanguageClient> = client.start().then(() => client, error => {
                this.log.error('The DSC language server could not be started', error);
                // A client whose start failed can't be started again. Forget it, so that the next
                // document or command tries with a new one instead of getting this failure back.
                if (this.starting === starting) {
                    this.starting = undefined;
                }
                client.dispose().catch(() => undefined);
                throw error;
            });
            this.starting = starting;
            // The failure is logged; callers that wait for the start see it themselves.
            starting.catch(() => undefined);
        }
        return this.starting;
    }

    /** What is needed to run a document: the state of dsc, and what is known about the resources the document uses. */
    async runContext(types: string[]): Promise<RunContextResult> {
        const client = await this.running();
        const params: RunContextParams = { types };
        const result = await client.sendRequest<RunContextResult>(RUN_CONTEXT_REQUEST, params);
        this.setStatus(result.status);
        return result;
    }

    /** Finds dsc again and asks it and every adapter for their resources. Resolves when that is done. */
    refresh(): Promise<ServerStatus> {
        return this.execute(SERVER_COMMANDS.refresh);
    }

    /** Forgets what was cached and discovers everything again. Resolves when that is done. */
    clearCache(): Promise<ServerStatus> {
        return this.execute(SERVER_COMMANDS.clearCache);
    }

    private async execute(command: string): Promise<ServerStatus> {
        const client = await this.running();
        const status = await client.sendRequest(ExecuteCommandRequest.type, { command, arguments: [] }) as ServerStatus | undefined;
        if (status) {
            this.setStatus(status);
        }
        return this.current;
    }

    /** Stops the server and waits for it to exit. */
    stop(): Promise<void> {
        if (!this.stopping) {
            const starting = this.starting;
            this.stopping = !starting
                ? Promise.resolve()
                : (async () => {
                    try {
                        await (await starting).stop();
                    } catch {
                        // It never started, or it is gone already.
                    }
                })();
        }
        return this.stopping;
    }

    dispose(): void {
        this.changed.dispose();
        void this.stop();
    }
}
