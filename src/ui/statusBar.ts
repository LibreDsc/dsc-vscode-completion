// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import * as vscode from 'vscode';
import { isDscDocument } from '../config';
import { ResourceRegistry } from '../discovery/resourceRegistry';

/** Shows the dsc version and discovery state while a configuration document is in the editor. */
export class DscStatusBar implements vscode.Disposable {
    private readonly item: vscode.StatusBarItem;
    private readonly disposables: vscode.Disposable[] = [];

    constructor(private readonly registry: ResourceRegistry) {
        this.item = vscode.window.createStatusBarItem('dsc.status', vscode.StatusBarAlignment.Right, 90);
        this.item.name = 'Microsoft DSC';
        this.item.command = 'dsc.showMenu';
        this.disposables.push(
            this.item,
            vscode.window.onDidChangeActiveTextEditor(() => this.update()),
            this.registry.onDidChange(() => this.update()),
        );
        this.update();
    }

    dispose(): void {
        this.disposables.forEach(disposable => disposable.dispose());
    }

    private update(): void {
        const document = vscode.window.activeTextEditor?.document;
        if (!document || !isDscDocument(document)) {
            this.item.hide();
            return;
        }

        const status = this.registry.getStatus();
        const version = status.dscVersion ? ` ${status.dscVersion}` : '';
        const tooltip = new vscode.MarkdownString();
        tooltip.appendMarkdown('**Microsoft DSC**\n\n');
        this.item.backgroundColor = undefined;

        switch (status.state) {
            case 'notFound':
                this.item.text = '$(warning) DSC not found';
                this.item.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
                tooltip.appendMarkdown('The `dsc` executable was not found in PATH. Install Microsoft DSC or set `dsc.path`.');
                break;
            case 'error':
                this.item.text = `$(error) DSC${version}`;
                tooltip.appendMarkdown(status.error ?? 'Resource discovery failed.');
                break;
            case 'loading':
                this.item.text = `$(sync~spin) DSC${version}`;
                break;
            default:
                this.item.text = `$(gear) DSC${version}`;
                break;
        }

        if (status.state !== 'notFound') {
            if (status.activity) {
                tooltip.appendMarkdown(`${status.activity}…\n\n`);
            }
            tooltip.appendMarkdown(`- Resources: ${status.resourceCount}${status.adaptedCount > 0 ? ` (${status.adaptedCount} adapted)` : ''}\n`);
            tooltip.appendMarkdown(`- Functions: ${status.functionCount}\n`);
            if (status.dscPath) {
                tooltip.appendMarkdown(`- Executable: \`${status.dscPath}\`\n`);
            }
            if (status.lastRefresh) {
                tooltip.appendMarkdown(`- Last refresh: ${status.lastRefresh.toLocaleTimeString()}\n`);
            }
        }
        tooltip.appendMarkdown('\n\nClick for DSC commands.');
        this.item.tooltip = tooltip;
        this.item.show();
    }
}
