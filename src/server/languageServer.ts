// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import * as path from 'path';
import {
    CodeActionKind,
    CodeLensRefreshRequest,
    Connection,
    DidChangeConfigurationNotification,
    DidChangeWatchedFilesNotification,
    ExecuteCommandParams,
    InitializeParams,
    InitializeResult,
    PositionEncodingKind,
    TextDocumentSyncKind,
    TextDocuments,
    WatchKind,
} from 'vscode-languageserver';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { DscCli } from '../discovery/dscCli';
import { DscLocator } from '../discovery/dscLocator';
import { ExpressionEvaluator } from '../discovery/expressionEvaluator';
import { DscMcpBridge } from '../discovery/mcpBridge';
import { PersistentCache, defaultCacheDirectory } from '../discovery/persistentCache';
import { ResourceRegistry } from '../discovery/resourceRegistry';
import { SecurityContextProbe } from '../discovery/securityContext';
import {
    DscInitializationOptions,
    RUN_CONTEXT_REQUEST,
    RunContextParams,
    RunContextResult,
    SERVER_COMMANDS,
    STATUS_NOTIFICATION,
    ServerStatus,
} from '../protocol';
import { DEFAULT_SETTINGS, Settings, dscSection, mergeSections, pushedDscSection, settingsFromObject } from '../settings';
import { ResourceInfo } from '../types';
import { ClientFeatures, clientFeatures } from './clientFeatures';
import { provideCodeLenses } from './codeLens';
import { ServerContext, isDscTextDocument } from './context';
import { DiagnosticsFeature } from './diagnostics';
import { provideDocumentLinks } from './documentLinks';
import {
    COMPLETION_TRIGGER_CHARACTERS,
    SIGNATURE_TRIGGER_CHARACTERS,
    provideCompletion,
    provideHover,
    provideSignatureHelp,
} from './languageFeatures';
import { ManifestWatcher } from './manifestWatcher';
import { provideSemanticTokens, semanticTokensLegend } from './semanticTokens';
import { ConnectionLog } from './serverLog';

/** How long the first read of the settings may take before the server goes on with what it has. */
const SETTINGS_TIMEOUT_MS = 5000;
/** Registry changes come in bursts while discovery runs; the client is asked to redraw once per burst. */
const REFRESH_DEBOUNCE_MS = 150;
/** Files that a `Microsoft.DSC/Include` instance can point at. */
const INCLUDE_TARGET_GLOB = '**/*.{yaml,yml,json}';

function debounce(action: () => void, delay: number): { (): void; cancel(): void } {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const trigger = (): void => {
        if (timer) {
            clearTimeout(timer);
        }
        timer = setTimeout(() => {
            timer = undefined;
            action();
        }, delay);
    };
    trigger.cancel = (): void => {
        if (timer) {
            clearTimeout(timer);
            timer = undefined;
        }
    };
    return trigger;
}

/**
 * The DSC language server: suggestions, checks, hover and the rest for configuration documents,
 * over the Language Server Protocol. It owns everything that is known about the dsc installation.
 */
export class DscLanguageServer {
    private readonly documents = new TextDocuments(TextDocument);
    private readonly log: ConnectionLog;
    private readonly locator: DscLocator;
    private readonly cli: DscCli;
    private readonly bridge: DscMcpBridge;
    private readonly securityContext: SecurityContextProbe;
    private readonly registry: ResourceRegistry;
    private readonly evaluator: ExpressionEvaluator;
    private readonly watcher: ManifestWatcher;
    private readonly diagnostics: DiagnosticsFeature;
    private readonly context: ServerContext;

    private settings: Settings = { ...DEFAULT_SETTINGS };
    private options: DscInitializationOptions = {};
    private features: ClientFeatures = clientFeatures(undefined);
    /** The settings the client passed when it started the server; what it sends later goes on top of them. */
    private startupSection: Record<string, unknown> | undefined;
    private started = false;
    private disposed = false;
    private disposing: Promise<void> | undefined;
    private canResolve = false;
    private lastStatus: string | undefined;
    private settingsReady!: () => void;
    private readonly whenReady = new Promise<void>(resolve => {
        this.settingsReady = resolve;
    });

    private readonly refreshSemanticTokens = debounce(() => {
        if (!this.disposed && this.features.semanticTokensRefresh) {
            this.connection.languages.semanticTokens.refresh().catch(() => undefined);
        }
    }, REFRESH_DEBOUNCE_MS);

    private readonly refreshCodeLenses = debounce(() => {
        if (!this.disposed && this.options.runCommands && this.features.codeLensRefresh) {
            this.connection.sendRequest(CodeLensRefreshRequest.type).catch(() => undefined);
        }
    }, REFRESH_DEBOUNCE_MS);

    constructor(private readonly connection: Connection) {
        this.log = new ConnectionLog(connection, () => this.options.logNotifications === true);
        this.locator = new DscLocator(this.log, () => this.settings.dscPath);
        this.cli = new DscCli(this.locator, this.log);
        this.bridge = new DscMcpBridge(this.log);
        this.securityContext = new SecurityContextProbe(this.log);
        const cacheDirectory = defaultCacheDirectory();
        const cache = new PersistentCache(this.log, cacheDirectory ? path.join(cacheDirectory, 'vscode-completion-cache.json') : undefined);
        this.registry = new ResourceRegistry(
            this.log,
            this.locator,
            this.cli,
            cache,
            () => ({ useMcp: this.settings.useMcp, adaptedResources: this.settings.adaptedResources }),
            this.bridge,
        );
        this.evaluator = new ExpressionEvaluator(this.log, this.cli, this.registry);
        this.watcher = new ManifestWatcher(this.log, this.registry);

        this.context = {
            connection,
            documents: this.documents,
            log: this.log,
            registry: this.registry,
            locator: this.locator,
            bridge: this.bridge,
            securityContext: this.securityContext,
            evaluator: this.evaluator,
            settings: () => this.settings,
            options: () => this.options,
            features: () => this.features,
            ready: () => this.whenReady,
            ensureStarted: () => this.ensureStarted(),
        };
        this.diagnostics = new DiagnosticsFeature(this.context);
        this.register();
    }

    /** Starts answering the client. */
    listen(): void {
        this.documents.listen(this.connection);
        this.connection.listen();
    }

    // ------------------------------------------------------------------------
    // Wiring
    // ------------------------------------------------------------------------

    private register(): void {
        const connection = this.connection;
        const ctx = this.context;

        connection.onInitialize(params => this.initialize(params));
        connection.onInitialized(() => {
            void this.initialized();
        });
        // Shutting down waits for the dsc processes to be gone; an exit without it still stops them.
        connection.onShutdown(() => this.dispose());
        connection.onExit(() => {
            void this.dispose();
        });

        connection.onCompletion((params, token) => provideCompletion(ctx, params, token));
        connection.onHover((params, token) => provideHover(ctx, params, token));
        connection.onSignatureHelp(params => provideSignatureHelp(ctx, params));
        connection.onCodeAction(params => this.diagnostics.provideCodeActions(params));
        connection.onCodeLens(params => provideCodeLenses(ctx, params));
        connection.onDocumentLinks((params, token) => provideDocumentLinks(ctx, params, token));
        connection.languages.semanticTokens.on((params, token) => provideSemanticTokens(ctx, params, token).then(tokens => tokens ?? { data: [] }));
        connection.onExecuteCommand(params => this.executeCommand(params));
        connection.onRequest(RUN_CONTEXT_REQUEST, (params: RunContextParams) => this.runContext(params));

        connection.onDidChangeConfiguration(change => {
            void this.configurationChanged(change.settings);
        });
        // An included file was created or removed in the workspace: whether an include path exists
        // may have changed. Included files outside the workspace are watched by the server itself.
        connection.onDidChangeWatchedFiles(() => this.diagnostics.validateAll());

        // The server is started for any client that asks, but dsc is only started once a
        // configuration document is actually in play.
        this.documents.onDidOpen(event => {
            if (isDscTextDocument(event.document)) {
                void this.whenReady.then(() => this.ensureStarted());
            }
        });
        this.documents.onDidChangeContent(event => this.diagnostics.schedule(event.document));
        this.documents.onDidSave(() => this.diagnostics.validateAll());
        this.documents.onDidClose(event => this.diagnostics.clear(event.document.uri));

        this.registry.onDidChange(() => {
            this.watcher.update();
            this.sendStatus();
            this.diagnostics.validateAll();
            this.refreshSemanticTokens();
            const canResolve = this.registry.getStatus().canResolve;
            if (canResolve !== this.canResolve) {
                this.canResolve = canResolve;
                this.refreshCodeLenses();
            }
        });
        this.bridge.onDidConnect(() => {
            const dscPath = this.locator.find();
            if (this.settings.parseExpressions && (!dscPath || !this.bridge.isParseExpressionUnsupported(dscPath))) {
                this.diagnostics.validateAll();
                this.refreshSemanticTokens();
            }
        });
    }

    private initialize(params: InitializeParams): InitializeResult {
        this.features = clientFeatures(params.capabilities);
        const options = params.initializationOptions;
        this.options = typeof options === 'object' && options !== null ? options as DscInitializationOptions : {};
        // Some clients send one object both as these options and as their settings later on, and
        // then the settings sit under `dsc` here as well.
        this.startupSection = dscSection(this.options.settings)
            ?? (this.options.dsc === undefined ? undefined : dscSection(this.options.dsc));
        if (this.startupSection) {
            this.settings = settingsFromObject(this.startupSection);
        }

        return {
            capabilities: {
                // Positions count UTF-16 code units, which every client can do and is what the documents are kept in.
                positionEncoding: PositionEncodingKind.UTF16,
                textDocumentSync: { openClose: true, change: TextDocumentSyncKind.Incremental, save: { includeText: false } },
                completionProvider: { triggerCharacters: COMPLETION_TRIGGER_CHARACTERS },
                hoverProvider: true,
                signatureHelpProvider: { triggerCharacters: SIGNATURE_TRIGGER_CHARACTERS },
                codeActionProvider: { codeActionKinds: [CodeActionKind.QuickFix] },
                codeLensProvider: this.options.runCommands ? { resolveProvider: false } : undefined,
                documentLinkProvider: { resolveProvider: false },
                semanticTokensProvider: { legend: semanticTokensLegend(this.options.expressionTokenTypes === true), full: true },
                executeCommandProvider: { commands: Object.values(SERVER_COMMANDS) },
            },
            serverInfo: { name: 'dsc-language-server', version: process.env.DSC_LANGUAGE_SERVER_VERSION },
        };
    }

    private async initialized(): Promise<void> {
        if (this.features.configurationRegistration) {
            this.connection.client.register(DidChangeConfigurationNotification.type, undefined).catch(() => undefined);
        }
        if (this.features.watchedFilesRegistration) {
            this.connection.client.register(DidChangeWatchedFilesNotification.type, {
                watchers: [{ globPattern: INCLUDE_TARGET_GLOB, kind: WatchKind.Create | WatchKind.Delete }],
            }).catch(() => undefined);
        }

        const pulled = await this.pullSettings();
        if (pulled) {
            this.applySettings(pulled);
        }
        this.log.info('The DSC language server is ready');
        this.settingsReady();
        this.canResolve = this.registry.getStatus().canResolve;
        this.sendStatus();
    }

    /** Stops everything, the dsc processes that are still running included, and resolves when those are gone. */
    private dispose(): Promise<void> {
        if (!this.disposing) {
            this.disposed = true;
            this.refreshSemanticTokens.cancel();
            this.refreshCodeLenses.cancel();
            this.diagnostics.dispose();
            this.watcher.dispose();
            this.registry.dispose();
            this.disposing = this.cli.dispose();
        }
        return this.disposing;
    }

    // ------------------------------------------------------------------------
    // Settings
    // ------------------------------------------------------------------------

    /** Asks the client for the `dsc` settings. Undefined when it can't be asked or doesn't answer. */
    private async pullSettings(): Promise<Settings | undefined> {
        if (!this.features.configuration) {
            return undefined;
        }
        try {
            let timer: ReturnType<typeof setTimeout> | undefined;
            const timeout = new Promise<undefined>(resolve => {
                timer = setTimeout(() => resolve(undefined), SETTINGS_TIMEOUT_MS);
            });
            const section = await Promise.race([this.connection.workspace.getConfiguration('dsc') as Promise<unknown>, timeout]);
            if (timer) {
                clearTimeout(timer);
            }
            return this.settingsWith(section);
        } catch (error) {
            this.log.debug(`The client did not return the dsc settings: ${error instanceof Error ? error.message : String(error)}`);
            return undefined;
        }
    }

    /**
     * The settings with what the client sent laid over what it passed at the start. A client that
     * only sends the settings it has changed doesn't put the others back to their defaults this way.
     */
    private settingsWith(received: unknown): Settings | undefined {
        const section = dscSection(received);
        return section ? settingsFromObject(mergeSections(this.startupSection, section)) : undefined;
    }

    private async configurationChanged(pushed: unknown): Promise<void> {
        // A client that can be asked is asked; one that can't sends the settings along.
        let next = await this.pullSettings();
        next ??= this.settingsWith(pushedDscSection(pushed));
        if (next) {
            this.applySettings(next);
        }
    }

    private applySettings(next: Settings): void {
        const previous = this.settings;
        this.settings = next;
        const changed = (key: keyof Settings): boolean => previous[key] !== next[key];

        if (changed('dscPath')) {
            this.locator.reset();
            this.bridge.reset();
        }
        if (changed('parseExpressions') && !next.parseExpressions && !next.useMcp) {
            void this.bridge.disconnect();
        }
        if (this.started && (changed('dscPath') || changed('useMcp') || changed('adaptedResources'))) {
            void this.registry.refresh({ force: true });
        }
        if (changed('validate') || changed('parseExpressions')) {
            this.diagnostics.validateAll();
        }
        if (changed('semanticHighlighting') || changed('parseExpressions')) {
            this.refreshSemanticTokens();
        }
        if (changed('codeLens')) {
            this.refreshCodeLenses();
        }
        if (changed('dscPath') && this.lastStatus !== undefined) {
            this.sendStatus();
        }
    }

    // ------------------------------------------------------------------------
    // Discovery, status and commands
    // ------------------------------------------------------------------------

    private ensureStarted(): void {
        if (!this.started && !this.disposed) {
            this.started = true;
            this.log.info('A DSC configuration document is open; starting resource discovery');
            this.registry.start();
        }
    }

    private status(): ServerStatus {
        const status = this.registry.getStatus();
        return { ...status, lastRefresh: status.lastRefresh?.toISOString() };
    }

    private sendStatus(): void {
        if (this.disposed) {
            return;
        }
        const status = this.status();
        const key = JSON.stringify(status);
        if (key === this.lastStatus) {
            return;
        }
        this.lastStatus = key;
        void this.connection.sendNotification(STATUS_NOTIFICATION, status);
    }

    private async executeCommand(params: ExecuteCommandParams): Promise<ServerStatus | undefined> {
        await this.whenReady;
        switch (params.command) {
            case SERVER_COMMANDS.refresh:
                this.started = true;
                this.locator.reset();
                await this.registry.refresh({ force: true });
                return this.status();
            case SERVER_COMMANDS.clearCache:
                this.started = true;
                await this.registry.clearCache();
                return this.status();
            default:
                this.log.warn(`Unknown command: ${params.command}`);
                return undefined;
        }
    }

    private async runContext(params: RunContextParams): Promise<RunContextResult> {
        await this.whenReady;
        this.ensureStarted();
        const types = (Array.isArray(params?.types) ? params.types : []).filter((type): type is string => typeof type === 'string');
        // Everything that takes time comes first. The status and the resources are read after it, in
        // one go: an answer that was put together earlier could be older than a status notification
        // that was sent in the meantime, and the client would take the old one for the latest.
        const [securityHost] = await Promise.all([this.securityContext.get(), this.registry.settle(types)]);
        const resources = new Map<string, ResourceInfo>();
        for (const type of types) {
            const resource = this.registry.getResource(type);
            if (resource) {
                resources.set(resource.type.toLowerCase(), resource);
            }
        }
        return { status: this.status(), resources: [...resources.values()], securityHost };
    }
}
