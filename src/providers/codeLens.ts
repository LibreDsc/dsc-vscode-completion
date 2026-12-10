// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import * as vscode from 'vscode';
import { getSettings, isJsonDocument } from '../config';
import { ResourceRegistry } from '../discovery/resourceRegistry';
import { buildModel } from '../language/docModel';
import { isExpression } from '../language/expressions';
import { findPair, isSeq, parse, rangeOf } from '../language/yamlDoc';

/** Shows the run commands above the document and the state commands above each instance. */
export class DscCodeLensProvider implements vscode.CodeLensProvider, vscode.Disposable {
    private readonly changed = new vscode.EventEmitter<void>();
    readonly onDidChangeCodeLenses = this.changed.event;
    private readonly subscriptions: vscode.Disposable[];
    private canResolve: boolean;

    constructor(private readonly registry: ResourceRegistry) {
        this.canResolve = registry.getStatus().canResolve;
        this.subscriptions = [
            vscode.workspace.onDidChangeConfiguration(event => {
                if (event.affectsConfiguration('dsc.codeLens')) {
                    this.changed.fire();
                }
            }),
            // Which commands there are depends on the dsc that discovery found.
            registry.onDidChange(() => {
                const canResolve = registry.getStatus().canResolve;
                if (canResolve !== this.canResolve) {
                    this.canResolve = canResolve;
                    this.changed.fire();
                }
            }),
        ];
    }

    dispose(): void {
        this.subscriptions.forEach(subscription => subscription.dispose());
        this.changed.dispose();
    }

    provideCodeLenses(document: vscode.TextDocument): vscode.CodeLens[] {
        if (!getSettings().codeLens) {
            return [];
        }
        const parsed = parse(document.getText(), isJsonDocument(document));
        const resources = findPair(parsed.doc.contents, 'resources');
        if (!resources || !isSeq(resources.value)) {
            return [];
        }

        const lenses: vscode.CodeLens[] = [];
        const top = new vscode.Range(0, 0, 0, 0);
        const documentCommands: [string, string, string][] = [
            ['Get', 'dsc.config.get', 'Read the current state of every instance (dsc config get)'],
            ['Test', 'dsc.config.test', 'Compare the current state with the document (dsc config test)'],
            ['What-if', 'dsc.config.whatIf', 'Show what applying the document would change (dsc config set --what-if)'],
            ['Apply', 'dsc.config.set', 'Apply the document to this computer (dsc config set)'],
        ];
        if (this.canResolve) {
            documentCommands.unshift(['Resolve', 'dsc.config.resolve', 'Show the document with parameters, expressions, copy loops and includes worked out (dsc config resolve)']);
        }
        for (const [title, command, tooltip] of documentCommands) {
            lenses.push(new vscode.CodeLens(top, { title, command, tooltip, arguments: [document.uri] }));
        }

        for (const instance of buildModel(parsed, this.registry).instances) {
            // Nested instances and instances with a computed type can't be run on their own.
            if (instance.scopePath.length !== 1 || !instance.type || isExpression(instance.type)) {
                continue;
            }
            const start = rangeOf(instance.map)?.start;
            if (start === undefined) {
                continue;
            }
            const line = document.positionAt(start).line;
            const range = new vscode.Range(line, 0, line, 0);
            lenses.push(new vscode.CodeLens(range, {
                title: 'Get state',
                command: 'dsc.instance.showState',
                tooltip: 'Read the current state of this instance',
                arguments: [document.uri, instance.path],
            }));
            lenses.push(new vscode.CodeLens(range, {
                title: 'Insert current state',
                command: 'dsc.instance.insertState',
                tooltip: 'Replace the properties of this instance with its current state',
                arguments: [document.uri, instance.path],
            }));
        }
        return lenses;
    }
}
