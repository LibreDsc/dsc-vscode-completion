// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import * as path from 'path';
import * as vscode from 'vscode';
import { ConfigRunner, ResultDocuments } from './commands/configRunner';
import { DOCUMENT_SELECTOR, getSettings, isDscDocument } from './config';
import { DscCli } from './discovery/dscCli';
import { DscLocator } from './discovery/dscLocator';
import { ExpressionEvaluator } from './discovery/expressionEvaluator';
import { DscMcpBridge } from './discovery/mcpBridge';
import { PersistentCache, defaultCacheDirectory } from './discovery/persistentCache';
import { ResourceRegistry } from './discovery/resourceRegistry';
import { SecurityContextProbe } from './discovery/securityContext';
import { Operation } from './language/results';
import { Logger } from './logger';
import { DscCodeLensProvider } from './providers/codeLens';
import { DscDiagnostics } from './providers/diagnostics';
import { DscDocumentLinkProvider } from './providers/documentLinks';
import { DscCompletionProvider, DscHoverProvider, DscSignatureHelpProvider } from './providers/languageProviders';
import { DscSemanticTokensProvider } from './providers/semanticTokens';
import { DscStatusBar } from './ui/statusBar';

const MANIFEST_PATTERN = '*.dsc.{resource,adaptedResource,manifests}.{json,yaml,yml}';
const WATCH_DEBOUNCE_MS = 2000;

let logger: Logger | undefined;

/**
 * Watches the directories dsc loads resource manifests from and refreshes the registry when a
 * manifest is added, changed or removed.
 */
class ManifestWatcher implements vscode.Disposable {
    private watchers: vscode.Disposable[] = [];
    private watched = '';
    private timer: ReturnType<typeof setTimeout> | undefined;

    constructor(
        private readonly log: Logger,
        private readonly registry: ResourceRegistry,
    ) {}

    update(): void {
        const directories = this.registry.getWatchDirectories().sort();
        const key = directories.join('|');
        if (key === this.watched) {
            return;
        }
        this.watched = key;
        this.disposeWatchers();
        for (const directory of directories) {
            const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(directory), MANIFEST_PATTERN));
            const changed = (): void => this.schedule(directory);
            this.watchers.push(watcher, watcher.onDidChange(changed), watcher.onDidCreate(changed), watcher.onDidDelete(changed));
        }
        this.log.debug(`Watching ${directories.length} director${directories.length === 1 ? 'y' : 'ies'} for resource manifest changes`);
    }

    private schedule(directory: string): void {
        this.registry.invalidateDirectory(directory);
        if (this.timer) {
            clearTimeout(this.timer);
        }
        this.timer = setTimeout(() => {
            this.timer = undefined;
            this.log.info('Resource manifests changed; refreshing');
            void this.registry.refresh({ changed: true });
        }, WATCH_DEBOUNCE_MS);
    }

    private disposeWatchers(): void {
        this.watchers.forEach(watcher => watcher.dispose());
        this.watchers = [];
    }

    dispose(): void {
        if (this.timer) {
            clearTimeout(this.timer);
        }
        this.disposeWatchers();
    }
}

export function activate(context: vscode.ExtensionContext): void {
    const log = new Logger('Microsoft DSC');
    logger = log;
    log.info('Activating Microsoft DSC extension...');

    const locator = new DscLocator(log, () => getSettings().dscPath);
    const cli = new DscCli(locator, log);
    const bridge = new DscMcpBridge(log);
    const securityContext = new SecurityContextProbe(log);
    const cacheDirectory = defaultCacheDirectory();
    const cache = new PersistentCache(log, cacheDirectory ? path.join(cacheDirectory, 'vscode-completion-cache.json') : undefined);
    const registry = new ResourceRegistry(
        log,
        locator,
        cli,
        cache,
        () => {
            const settings = getSettings();
            return { useMcp: settings.useMcp, adaptedResources: settings.adaptedResources };
        },
        bridge,
    );

    // The extension activates for every YAML and JSON file so that loose files work without a
    // workspace, but dsc is only started once a configuration document is actually in play.
    let started = false;
    const ensureStarted = (): void => {
        if (!started) {
            started = true;
            log.info('A DSC configuration document is open; starting resource discovery');
            registry.start();
        }
    };

    const watcher = new ManifestWatcher(log, registry);
    // The command palette only offers what the installed dsc can do.
    let canResolve: boolean | undefined;
    const updateContext = (): void => {
        const next = registry.getStatus().canResolve;
        if (next !== canResolve) {
            canResolve = next;
            void vscode.commands.executeCommand('setContext', 'dsc.canResolve', next);
        }
    };
    updateContext();
    const diagnostics = new DscDiagnostics(log, registry, locator, bridge, securityContext, ensureStarted);
    const codeLens = new DscCodeLensProvider(registry);
    const semanticTokens = new DscSemanticTokensProvider(log, registry, locator, bridge, ensureStarted);
    const results = new ResultDocuments();
    const runner = new ConfigRunner(log, registry, cli, locator, results, securityContext);

    context.subscriptions.push(
        { dispose: () => registry.dispose() },
        watcher,
        diagnostics,
        codeLens,
        semanticTokens,
        new DscStatusBar(registry),
        registry.onDidChange(() => watcher.update()),
        registry.onDidChange(updateContext),
        vscode.workspace.registerTextDocumentContentProvider(ResultDocuments.scheme, results),
        vscode.languages.registerCompletionItemProvider(
            DOCUMENT_SELECTOR,
            new DscCompletionProvider(log, registry, ensureStarted),
            ...DscCompletionProvider.triggerCharacters,
        ),
        vscode.languages.registerHoverProvider(
            DOCUMENT_SELECTOR,
            new DscHoverProvider(log, registry, locator, bridge, new ExpressionEvaluator(log, cli, registry), ensureStarted),
        ),
        vscode.languages.registerSignatureHelpProvider(
            DOCUMENT_SELECTOR,
            new DscSignatureHelpProvider(log, registry),
            ...DscSignatureHelpProvider.triggerCharacters,
        ),
        vscode.languages.registerCodeActionsProvider(DOCUMENT_SELECTOR, diagnostics, {
            providedCodeActionKinds: DscDiagnostics.providedCodeActionKinds,
        }),
        vscode.languages.registerCodeLensProvider(DOCUMENT_SELECTOR, codeLens),
        vscode.languages.registerDocumentLinkProvider(DOCUMENT_SELECTOR, new DscDocumentLinkProvider(registry)),
        vscode.languages.registerDocumentSemanticTokensProvider(
            DOCUMENT_SELECTOR,
            semanticTokens,
            DscSemanticTokensProvider.legend,
        ),
        vscode.workspace.onDidOpenTextDocument(document => {
            if (isDscDocument(document)) {
                ensureStarted();
            }
        }),
        vscode.workspace.onDidChangeConfiguration(event => {
            if (event.affectsConfiguration('dsc.path')) {
                locator.reset();
                bridge.reset();
            }
            if (event.affectsConfiguration('dsc.server.parseExpressions') && !getSettings().parseExpressions && !getSettings().useMcp) {
                void bridge.disconnect();
            }
            if (started && (event.affectsConfiguration('dsc.path') || event.affectsConfiguration('dsc.discovery'))) {
                void registry.refresh({ force: true });
            }
        }),
    );

    const register = (command: string, handler: (...args: unknown[]) => unknown): void => {
        context.subscriptions.push(vscode.commands.registerCommand(command, handler));
    };

    register('dsc.clearCache', async () => {
        started = true;
        await vscode.window.withProgress(
            { location: vscode.ProgressLocation.Notification, title: 'DSC: Clearing the cache and discovering resources…' },
            () => registry.clearCache(),
        );
        void vscode.window.showInformationMessage(`DSC cache cleared. Discovered ${registry.getResources().length} resource(s)`);
    });

    register('dsc.refresh', async () => {
        started = true;
        locator.reset();
        await vscode.window.withProgress(
            { location: vscode.ProgressLocation.Window, title: 'DSC: Refreshing resources…' },
            () => registry.refresh({ force: true }),
        );
        const status = registry.getStatus();
        if (status.state === 'notFound') {
            void vscode.window.showWarningMessage('The dsc executable was not found. Install Microsoft DSC or set dsc.path.');
        } else if (status.state === 'error') {
            void vscode.window.showErrorMessage(`DSC resource discovery failed: ${status.error ?? 'see the log'}`);
        } else {
            void vscode.window.showInformationMessage(`DSC found ${status.resourceCount} resource(s), ${status.adaptedCount} of them adapted.`);
        }
    });

    register('dsc.showLog', () => log.show());

    for (const operation of ['get', 'test', 'whatIf', 'set', 'export', 'resolve'] as Operation[]) {
        register(`dsc.config.${operation}`, target => {
            ensureStarted();
            return runner.run(operation, target);
        });
    }
    register('dsc.instance.showState', (target, instancePath) => runner.instanceState('show', target, instancePath));
    register('dsc.instance.insertState', (target, instancePath) => runner.instanceState('insert', target, instancePath));

    register('dsc.showMenu', async () => {
        const items: (vscode.QuickPickItem & { command: string })[] = [
            { label: '$(eye) Get Current State', description: 'dsc config get', command: 'dsc.config.get' },
            { label: '$(beaker) Test Desired State', description: 'dsc config test', command: 'dsc.config.test' },
            { label: '$(diff) Preview Changes', description: 'dsc config set --what-if', command: 'dsc.config.whatIf' },
            { label: '$(play) Apply Configuration', description: 'dsc config set', command: 'dsc.config.set' },
            { label: '$(export) Export Current State as Configuration', description: 'dsc config export', command: 'dsc.config.export' },
            { label: '$(refresh) Refresh Resources', command: 'dsc.refresh' },
            { label: '$(trash) Clear Cache', command: 'dsc.clearCache' },
            { label: '$(output) Show Log', command: 'dsc.showLog' },
            { label: '$(settings-gear) Open Settings', command: 'dsc.openSettings' },
        ];
        const status = registry.getStatus();
        if (status.canResolve) {
            items.unshift({ label: '$(open-preview) Preview Resolved Document', description: 'dsc config resolve', command: 'dsc.config.resolve' });
        }
        const picked = await vscode.window.showQuickPick(items, {
            placeHolder: status.dscVersion ? `Microsoft DSC ${status.dscVersion} — ${status.resourceCount} resources` : 'Microsoft DSC',
        });
        if (picked) {
            await vscode.commands.executeCommand(picked.command);
        }
    });

    register('dsc.openSettings', () => vscode.commands.executeCommand('workbench.action.openSettings', '@ext:LibreDsc.dsc-vscode-completion-provider'));

    if (vscode.workspace.textDocuments.some(isDscDocument)) {
        ensureStarted();
    }

    context.subscriptions.push({ dispose: () => log.dispose() });
    log.info('Activated Microsoft DSC extension');
}

export function deactivate(): void {
    logger?.info('Microsoft DSC extension deactivated');
}
