// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import * as vscode from 'vscode';
import { DscServer } from './client/dscServer';
import { ConfigRunner, ResultDocuments } from './commands/configRunner';
import { isDscDocument } from './config';
import { Operation } from './language/results';
import { Logger } from './logger';
import { DscStatusBar } from './ui/statusBar';

let logger: Logger | undefined;
let server: DscServer | undefined;

/**
 * The extension is a client of the DSC language server (`src/server`), which provides the
 * suggestions, checks, hover, quick fixes, links, highlighting and code lenses. What is left here is
 * what belongs to VS Code: starting the server, the commands that run a document with dsc, the
 * views that show what came back, the command menu and the status bar.
 */
export function activate(context: vscode.ExtensionContext): void {
    const log = new Logger('Microsoft DSC');
    logger = log;
    log.info('Activating Microsoft DSC extension...');

    const dsc = new DscServer(context, log);
    server = dsc;

    // The extension activates for every YAML and JSON file so that loose files work without a
    // workspace, but the server (and with it dsc) is only started once a configuration document
    // is actually in play.
    const startIfNeeded = (document: vscode.TextDocument): void => {
        if (isDscDocument(document)) {
            void dsc.start().catch(() => undefined);
        }
    };

    // The command palette only offers what the installed dsc can do.
    let canResolve: boolean | undefined;
    const updateContext = (): void => {
        const next = dsc.status.canResolve;
        if (next !== canResolve) {
            canResolve = next;
            void vscode.commands.executeCommand('setContext', 'dsc.canResolve', next);
        }
    };
    updateContext();

    const results = new ResultDocuments();
    const runner = new ConfigRunner(log, dsc, results);

    context.subscriptions.push(
        dsc,
        new DscStatusBar(dsc),
        dsc.onDidChangeStatus(updateContext),
        vscode.workspace.registerTextDocumentContentProvider(ResultDocuments.scheme, results),
        vscode.workspace.onDidOpenTextDocument(startIfNeeded),
    );

    const register = (command: string, handler: (...args: unknown[]) => unknown): void => {
        context.subscriptions.push(vscode.commands.registerCommand(command, handler));
    };

    /** Runs a command of the server and tells the user when the server can't be reached. */
    const withServer = async <T>(action: () => Thenable<T>): Promise<T | undefined> => {
        try {
            return await action();
        } catch (error) {
            log.error('The DSC language server did not answer', error);
            const choice = await vscode.window.showErrorMessage('The DSC language server is not running.', 'Show Log');
            if (choice === 'Show Log') {
                log.show();
            }
            return undefined;
        }
    };

    register('dsc.clearCache', async () => {
        const status = await withServer(() => vscode.window.withProgress(
            { location: vscode.ProgressLocation.Notification, title: 'DSC: Clearing the cache and discovering resources…' },
            () => dsc.clearCache(),
        ));
        if (status) {
            void vscode.window.showInformationMessage(`DSC cache cleared. Discovered ${status.resourceCount} resource(s)`);
        }
    });

    register('dsc.refresh', async () => {
        const status = await withServer(() => vscode.window.withProgress(
            { location: vscode.ProgressLocation.Window, title: 'DSC: Refreshing resources…' },
            () => dsc.refresh(),
        ));
        if (!status) {
            return;
        }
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
        register(`dsc.config.${operation}`, target => runner.run(operation, target));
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
        const status = dsc.status;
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

    vscode.workspace.textDocuments.forEach(startIfNeeded);

    context.subscriptions.push({ dispose: () => log.dispose() });
    log.info('Activated Microsoft DSC extension');
}

export function deactivate(): Promise<void> | undefined {
    logger?.info('Microsoft DSC extension deactivated');
    // Wait for the server to exit, so that it can stop the dsc processes it started.
    return server?.stop();
}
