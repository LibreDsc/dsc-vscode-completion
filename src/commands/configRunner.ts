// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { getSettings, isDscDocument, isJsonDocument } from '../config';
import { DscCli, RunResult } from '../discovery/dscCli';
import { DscLocator } from '../discovery/dscLocator';
import { parameterFileCandidates, traceMessage } from '../discovery/parsers';
import { ResourceRegistry } from '../discovery/resourceRegistry';
import { SecurityContextProbe } from '../discovery/securityContext';
import { buildModel, instanceAtPath } from '../language/docModel';
import { buildPropertiesEdit, buildSingleInstanceConfig, writableState } from '../language/edits';
import { Operation, ResultView, buildResultView, flattenResults } from '../language/results';
import { securityMismatch, securityRemedy, unmetSecurityRequirements } from '../language/securityContext';
import { ParsedDocument, parse } from '../language/yamlDoc';
import { Logger } from '../logger';
import { PathSegment } from '../types';

const OPERATION_TITLES: Record<Operation, string> = {
    get: 'Reading the current state',
    test: 'Testing the desired state',
    set: 'Applying the configuration',
    whatIf: 'Previewing changes',
    export: 'Exporting',
    resolve: 'Resolving the document',
};

/** Serves the read-only documents that show what dsc returned. */
export class ResultDocuments implements vscode.TextDocumentContentProvider {
    static readonly scheme = 'dsc-result';
    private readonly contents = new Map<string, string>();
    private counter = 0;

    provideTextDocumentContent(uri: vscode.Uri): string {
        return this.contents.get(uri.toString()) ?? '';
    }

    add(name: string, content: string): vscode.Uri {
        const uri = vscode.Uri.from({ scheme: ResultDocuments.scheme, path: `/${++this.counter}/${name}` });
        this.contents.set(uri.toString(), content);
        // Results are only looked at right after a run; keep a handful around.
        while (this.contents.size > 24) {
            const oldest = this.contents.keys().next().value;
            if (oldest === undefined) {
                break;
            }
            this.contents.delete(oldest);
        }
        return uri;
    }
}

interface Invocation {
    output: unknown;
    result: RunResult;
}

/** Runs `dsc config` operations for the document in the editor and shows what came back. */
export class ConfigRunner {
    constructor(
        private readonly log: Logger,
        private readonly registry: ResourceRegistry,
        private readonly cli: DscCli,
        private readonly locator: DscLocator,
        private readonly results: ResultDocuments,
        private readonly securityContext: SecurityContextProbe,
    ) {}

    private async resolveDocument(target: unknown): Promise<vscode.TextDocument | undefined> {
        const document = target instanceof vscode.Uri
            ? await vscode.workspace.openTextDocument(target)
            : vscode.window.activeTextEditor?.document;
        if (!document || !isDscDocument(document)) {
            void vscode.window.showWarningMessage('Open a DSC configuration document (*.dsc.yaml, *.dsc.config.yaml or *.dsc.json) first.');
            return undefined;
        }
        if (!this.locator.find()) {
            const choice = await vscode.window.showErrorMessage('The dsc executable was not found. Install Microsoft DSC or set dsc.path.', 'Open Settings');
            if (choice === 'Open Settings') {
                void vscode.commands.executeCommand('workbench.action.openSettings', 'dsc.path');
            }
            return undefined;
        }
        return document;
    }

    private baseName(document: vscode.TextDocument): string {
        return document.isUntitled ? 'untitled' : path.basename(document.fileName);
    }

    private workingDirectory(document: vscode.TextDocument): string | undefined {
        if (document.uri.scheme === 'file') {
            return path.dirname(document.uri.fsPath);
        }
        return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    }

    /** A parameters file that sits next to the document, used when the document declares parameters. */
    private parametersFile(document: vscode.TextDocument): string | undefined {
        if (document.uri.scheme !== 'file') {
            return undefined;
        }
        const parsed = parse(document.getText(), isJsonDocument(document));
        if (buildModel(parsed, this.registry).parameters.size === 0) {
            return undefined;
        }
        const directory = path.dirname(document.uri.fsPath);
        for (const candidate of parameterFileCandidates(path.basename(document.uri.fsPath))) {
            const filePath = path.join(directory, candidate);
            if (fs.existsSync(filePath)) {
                return filePath;
            }
        }
        return undefined;
    }

    private globalArgs(): string[] {
        return ['--trace-level', getSettings().traceLevel, '--trace-format', 'plaintext'];
    }

    /**
     * Asks before a run that dsc would refuse. A document or an instance can require a security
     * context, and dsc runs the way VS Code does. `parsed` is the document that dsc is given.
     */
    private async confirmSecurityContext(parsed: ParsedDocument, name: string): Promise<boolean> {
        const host = await this.securityContext.get();
        if (!host) {
            return true;
        }
        const unmet = unmetSecurityRequirements(parsed, buildModel(parsed, this.registry), host);
        if (unmet.length === 0) {
            return true;
        }
        // Every unmet requirement asks for the same thing: the opposite of how VS Code is running.
        const required = unmet[0].required;
        let subject = name;
        if (unmet.every(requirement => requirement.instance)) {
            const instances = new Set(unmet.map(requirement => requirement.instance));
            const label = unmet[0].instance?.name ?? unmet[0].instance?.type;
            subject = instances.size === 1
                ? `${label ? `'${label}'` : 'An instance'} in ${name}`
                : `${instances.size} instances in ${name}`;
        }
        const message = securityMismatch(subject, required, host);
        this.log.warn(message);
        const choice = await vscode.window.showWarningMessage(
            message,
            { modal: true, detail: `dsc is started by VS Code and will refuse to run it. ${securityRemedy(required, host)} and run the command again.` },
            'Run Anyway',
        );
        return choice === 'Run Anyway';
    }

    private async invoke(args: string[], input: string | undefined, cwd: string | undefined, title: string): Promise<Invocation | undefined> {
        this.log.info(`> dsc ${args.join(' ')}`);
        let result: RunResult | undefined;
        let cancelled = false;
        try {
            result = await vscode.window.withProgress(
                { location: vscode.ProgressLocation.Notification, title: `DSC: ${title}…`, cancellable: true },
                async (_progress, token) => {
                    const controller = new AbortController();
                    token.onCancellationRequested(() => {
                        cancelled = true;
                        controller.abort();
                    });
                    return this.cli.run(args, { input, cwd, signal: controller.signal, onStderr: line => this.log.info(line) });
                },
            );
        } catch (error) {
            if (cancelled) {
                this.log.info('Cancelled');
                return undefined;
            }
            this.log.error('dsc could not be run', error);
            void vscode.window.showErrorMessage(`dsc could not be run: ${error instanceof Error ? error.message : String(error)}`);
            return undefined;
        }

        let output: unknown;
        const stdout = result.stdout.trim();
        if (stdout) {
            try {
                output = JSON.parse(stdout);
            } catch {
                const lastLine = stdout.split(/\r?\n/).pop() ?? '';
                try {
                    output = JSON.parse(lastLine);
                } catch {
                    output = undefined;
                }
            }
        }
        if (output === undefined || output === null) {
            const reason = traceMessage(result.stderr.trim().split(/\r?\n/).filter(line => line.length > 0).pop() ?? 'no output');
            const choice = await vscode.window.showErrorMessage(`dsc exited with code ${result.code}: ${reason}`, 'Show Log');
            if (choice === 'Show Log') {
                this.log.show();
            }
            return undefined;
        }
        return { output, result };
    }

    async run(operation: Operation, target?: unknown): Promise<void> {
        const document = await this.resolveDocument(target);
        if (!document) {
            return;
        }
        const name = this.baseName(document);

        // Resolving invokes nothing, so dsc doesn't check the security context for it.
        if (operation !== 'resolve' && !await this.confirmSecurityContext(parse(document.getText(), isJsonDocument(document)), name)) {
            return;
        }

        if (operation === 'set') {
            const choice = await vscode.window.showWarningMessage(
                `Apply ${name} to this computer?`,
                { modal: true, detail: 'dsc config set changes the state of this computer to match the document. Preview shows what would change without changing anything.' },
                'Apply',
                'Preview Changes',
            );
            if (!choice) {
                return;
            }
            if (choice === 'Preview Changes') {
                operation = 'whatIf';
            }
        }

        if (operation === 'resolve' && !(this.registry.getStatus().canResolve || await this.cli.supportsConfigResolve())) {
            const version = this.registry.getStatus().dscVersion;
            void vscode.window.showWarningMessage(
                `Previewing the resolved document needs dsc 3.4.0-preview.5 or later${version ? `; this is dsc ${version}` : ''}.`,
            );
            return;
        }

        const args = [...this.globalArgs(), 'config'];
        const parametersFile = this.parametersFile(document);
        if (parametersFile) {
            args.push('--parameters-file', parametersFile);
            this.log.info(`Using parameters from ${parametersFile}`);
        }
        args.push(operation === 'whatIf' ? 'set' : operation);
        if (operation === 'whatIf') {
            args.push('--what-if');
        }

        // An unsaved document goes through stdin so that what runs is what is on screen.
        let input: string | undefined;
        if (document.isDirty || document.isUntitled || document.uri.scheme !== 'file') {
            args.push('--file', '-');
            input = document.getText();
        } else {
            args.push('--file', document.uri.fsPath);
        }
        args.push('--output-format', 'json');

        const invocation = await this.invoke(args, input, this.workingDirectory(document), OPERATION_TITLES[operation]);
        if (!invocation) {
            return;
        }
        const view = buildResultView(operation, invocation.output, name, isJsonDocument(document));
        if (parametersFile) {
            view.summary += ` Parameters: ${path.basename(parametersFile)}.`;
        }
        if (operation === 'resolve' && this.hasSecureParameters(document)) {
            // dsc writes the values it was given into the resolved document, secure ones included.
            view.summary += ' The preview shows the values of secure parameters as plain text.';
        }
        await this.present(view, operation, name, invocation.result.code);
    }

    private hasSecureParameters(document: vscode.TextDocument): boolean {
        const parsed = parse(document.getText(), isJsonDocument(document));
        return [...buildModel(parsed, this.registry).parameters.values()]
            .some(parameter => parameter.type === 'secureString' || parameter.type === 'secureObject');
    }

    private async present(view: ResultView, operation: Operation, name: string, exitCode: number | null): Promise<void> {
        view.messages.forEach(message => this.log.info(message));
        const stem = name.replace(/\.(ya?ml|json)$/i, '');

        if (operation === 'export') {
            const exported = await vscode.workspace.openTextDocument({ language: 'yaml', content: view.right.content });
            await vscode.window.showTextDocument(exported, { viewColumn: vscode.ViewColumn.Beside, preview: false });
        } else if (view.left) {
            const left = this.results.add(`${stem}.${operation}.left.yaml`, view.left.content);
            const right = this.results.add(`${stem}.${operation}.right.yaml`, view.right.content);
            await vscode.commands.executeCommand(
                'vscode.diff',
                left,
                right,
                `${name}: ${view.left.title} ↔ ${view.right.title}`,
                { viewColumn: vscode.ViewColumn.Beside, preview: true },
            );
        } else {
            // Results are served from memory and are read-only; nothing is written to disk.
            const uri = this.results.add(`${stem}.${operation}.${view.right.language ?? 'yaml'}`, view.right.content);
            await vscode.window.showTextDocument(uri, { viewColumn: vscode.ViewColumn.Beside, preview: true });
        }

        const failed = view.hadErrors || (exitCode !== 0 && exitCode !== null);
        const summary = failed ? `${view.summary} dsc reported errors (exit code ${exitCode}).` : view.summary;
        const show = failed
            ? vscode.window.showErrorMessage
            : view.attention > 0 && operation === 'test' ? vscode.window.showWarningMessage : vscode.window.showInformationMessage;
        const choice = await show(`DSC: ${summary}`, 'Show Log');
        if (choice === 'Show Log') {
            this.log.show();
        }
    }

    /** Reads the current state of one instance and shows it, or writes it into the instance's properties. */
    async instanceState(mode: 'show' | 'insert', target: unknown, instancePath: unknown): Promise<void> {
        const document = await this.resolveDocument(target);
        if (!document || !Array.isArray(instancePath)) {
            return;
        }
        const isJson = isJsonDocument(document);
        const parsed = parse(document.getText(), isJson);
        const instance = instanceAtPath(buildModel(parsed, this.registry), instancePath as PathSegment[]);
        const config = instance ? buildSingleInstanceConfig(parsed, instance) : undefined;
        if (!instance || !config) {
            void vscode.window.showWarningMessage('The resource instance could not be found in the document. Save or fix the document and try again.');
            return;
        }

        // The instance is run with the directives of the document, so both can set a requirement.
        if (!await this.confirmSecurityContext(parse(config, true), this.baseName(document))) {
            return;
        }

        const args = [...this.globalArgs(), 'config'];
        const parametersFile = this.parametersFile(document);
        if (parametersFile) {
            args.push('--parameters-file', parametersFile);
        }
        args.push('get', '--file', '-', '--output-format', 'json');
        const label = `${instance.name ?? instance.type ?? 'instance'}`;
        const invocation = await this.invoke(args, config, this.workingDirectory(document), `Reading the state of ${label}`);
        if (!invocation) {
            return;
        }

        if (mode === 'show') {
            const view = buildResultView('get', invocation.output, `${this.baseName(document)} › ${label}`);
            await this.present(view, 'get', `${label}.yaml`, invocation.result.code);
            return;
        }

        const flat = flattenResults((invocation.output as { results?: unknown }).results);
        if (flat.length !== 1) {
            void vscode.window.showWarningMessage(
                flat.length === 0
                    ? `dsc returned no state for ${label}.`
                    : `${label} contains nested instances; their state can't be written into a single properties block.`,
            );
            return;
        }

        // The document may have changed while dsc was running; look the instance up again.
        const current = parse(document.getText(), isJson);
        const currentInstance = instanceAtPath(buildModel(current, this.registry), instancePath as PathSegment[]);
        if (!currentInstance || currentInstance.name !== instance.name || currentInstance.type !== instance.type) {
            void vscode.window.showWarningMessage('The document changed while dsc was running. Nothing was inserted.');
            return;
        }
        const resource = instance.type ? this.registry.getResource(instance.type) : undefined;
        let properties = writableState(flat[0].result.actualState, resource?.schema);
        if (Object.keys(properties).length === 0) {
            // The schema and the reported state don't line up; fall back to everything that isn't a result property.
            properties = writableState(flat[0].result.actualState, undefined);
        }
        if (Object.keys(properties).length === 0) {
            void vscode.window.showInformationMessage(`dsc returned no properties for ${label}; the document was left as it is.`);
            return;
        }
        const edit = buildPropertiesEdit(current, currentInstance, properties);
        if (!edit) {
            void vscode.window.showWarningMessage(`The properties of ${label} could not be updated.`);
            return;
        }
        const workspaceEdit = new vscode.WorkspaceEdit();
        workspaceEdit.replace(document.uri, new vscode.Range(document.positionAt(edit.start), document.positionAt(edit.end)), edit.newText);
        await vscode.workspace.applyEdit(workspaceEdit);
    }
}
