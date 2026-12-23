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
    private readonly client: LanguageClient;
    private readonly changed = new vscode.EventEmitter<void>();
    private current: ServerStatus = IDLE_STATUS;
    private starting: Promise<void> | undefined;
    private stopping: Promise<void> | undefined;

    /** Fires when {@link status} changed. */
    readonly onDidChangeStatus = this.changed.event;

    constructor(context: vscode.ExtensionContext, private readonly log: Logger) {
        const module = context.asAbsolutePath(path.join('out', 'server.js'));
        const serverOptions: ServerOptions = {
            run: { module, transport: TransportKind.ipc },
            debug: { module, transport: TransportKind.ipc, options: { execArgv: ['--nolazy', `--inspect=${DEBUG_PORT}`] } },
        };
        const clientOptions: LanguageClientOptions = {
            documentSelector: DOCUMENT_SELECTOR,
            outputChannel: log.channel,
            initializationOptions: (): DscInitializationOptions => ({
                settings: settingsSection(),
                runCommands: true,
                refreshCommand: 'dsc.refresh',
                retriggerCommand: 'editor.action.triggerSuggest',
                logNotifications: true,
            }),
        };
        this.client = new LanguageClient('dsc', 'Microsoft DSC', serverOptions, clientOptions);
        this.client.onNotification(STATUS_NOTIFICATION, (status: ServerStatus) => this.setStatus(status));
        this.client.onNotification(LOG_NOTIFICATION, (params: LogParams) => this.log.write(params.level, params.message));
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
     * JSON file, so the server is only started once a configuration document is in play.
     */
    start(): Promise<void> {
        if (this.stopping) {
            return Promise.reject(new Error('The DSC language server was stopped.'));
        }
        if (!this.starting) {
            this.log.info('Starting the DSC language server');
            this.starting = this.client.start().catch(error => {
                this.log.error('The DSC language server could not be started', error);
                throw error;
            });
            // The failure is logged; callers that wait for the start see it themselves.
            this.starting.catch(() => undefined);
        }
        return this.starting;
    }

    /** What is needed to run a document: the state of dsc, and what is known about the resources the document uses. */
    async runContext(types: string[]): Promise<RunContextResult> {
        await this.start();
        const params: RunContextParams = { types };
        const result = await this.client.sendRequest<RunContextResult>(RUN_CONTEXT_REQUEST, params);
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
        await this.start();
        const status = await this.client.sendRequest(ExecuteCommandRequest.type, { command, arguments: [] }) as ServerStatus | undefined;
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
                        await starting;
                        await this.client.stop();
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
