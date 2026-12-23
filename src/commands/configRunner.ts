// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import * as path from 'path';
import * as vscode from 'vscode';
import { DscServer } from '../client/dscServer';
import { getSettings, isDscDocument, isJsonDocument } from '../config';
import { DscCli, RunResult } from '../discovery/dscCli';
import { findParametersFile, readParameterValues } from '../discovery/parametersFile';
import { traceMessage } from '../discovery/parsers';
import { knowledgeOf } from '../knowledge';
import { buildModel, collectTypeNames, instanceAtPath } from '../language/docModel';
import { buildPropertiesEdit, buildSingleInstanceConfig, writableState } from '../language/edits';
import { missingParameters, parameterSpecs, parametersArgument, redactParameters } from '../language/parameterInput';
import { Operation, ResultView, buildResultView, flattenResults } from '../language/results';
import { SecurityHost, securityMismatch, securityRemedy, unmetSecurityRequirements } from '../language/securityContext';
import { ParsedDocument, parse } from '../language/yamlDoc';
import { Logger } from '../logger';
import { ServerStatus } from '../protocol';
import { DscKnowledge, PathSegment, ResourceInfo } from '../types';
import { askForParameters } from './parameterPrompts';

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

/** A document that is about to be run, with what the language server knows that the run needs. */
interface Run {
    document: vscode.TextDocument;
    /** The resources the document uses, as the server knows them. */
    knowledge: DscKnowledge;
    status: ServerStatus;
    securityHost: SecurityHost | undefined;
}

/** The parameter values a run is given. */
interface RunParameters {
    /** The arguments for dsc that carry the values. */
    args: string[];
    /** The same arguments without the values of secure parameters, for the log. */
    shownArgs: string[];
    /** The parameters file next to the document, when it has one. */
    file?: string;
    /** The names of the parameters that were asked for. */
    entered: string[];
}

/** The document a command was started for: a code lens passes its address as text. */
function toUri(target: unknown): vscode.Uri | undefined {
    if (target instanceof vscode.Uri) {
        return target;
    }
    if (typeof target === 'string' && target.length > 0) {
        try {
            return vscode.Uri.parse(target, true);
        } catch {
            return undefined;
        }
    }
    return undefined;
}

/**
 * Runs `dsc config` operations for the document in the editor and shows what came back. dsc is
 * started here, by the extension; where dsc is and what the resources of the document look like
 * comes from the language server, which found that out already.
 */
export class ConfigRunner {
    private readonly cli: DscCli;
    /** What was entered for the parameters of a document, by its address, to offer again on the next run. */
    private readonly entered = new Map<string, Map<string, unknown>>();

    constructor(
        private readonly log: Logger,
        private readonly server: DscServer,
        private readonly results: ResultDocuments,
    ) {
        this.cli = new DscCli({ find: () => this.server.status.dscPath }, log);
    }

    private async prepare(target: unknown): Promise<Run | undefined> {
        const uri = toUri(target);
        const document = uri
            ? await vscode.workspace.openTextDocument(uri)
            : vscode.window.activeTextEditor?.document;
        if (!document || !isDscDocument(document)) {
            void vscode.window.showWarningMessage('Open a DSC configuration document (*.dsc.yaml, *.dsc.config.yaml or *.dsc.json) first.');
            return undefined;
        }

        let context;
        try {
            context = await this.server.runContext(collectTypeNames(parse(document.getText(), isJsonDocument(document))));
        } catch (error) {
            this.log.error('The DSC language server did not answer', error);
            const choice = await vscode.window.showErrorMessage('The DSC language server is not running, so the document can\'t be run.', 'Show Log');
            if (choice === 'Show Log') {
                this.log.show();
            }
            return undefined;
        }

        if (!context.status.dscPath) {
            const choice = await vscode.window.showErrorMessage('The dsc executable was not found. Install Microsoft DSC or set dsc.path.', 'Open Settings');
            if (choice === 'Open Settings') {
                void vscode.commands.executeCommand('workbench.action.openSettings', 'dsc.path');
            }
            return undefined;
        }
        return { document, knowledge: knowledgeOf(context.resources), status: context.status, securityHost: context.securityHost };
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
    private parametersFile(run: Run): string | undefined {
        const document = run.document;
        if (document.uri.scheme !== 'file') {
            return undefined;
        }
        const parsed = parse(document.getText(), isJsonDocument(document));
        if (buildModel(parsed, run.knowledge).parameters.size === 0) {
            return undefined;
        }
        return findParametersFile(document.uri.fsPath);
    }

    /**
     * Works out what the run gets for parameters, and asks for every value that is missing: a
     * parameter that the document reads, that has no default and that the parameters file doesn't
     * set. dsc would stop at it with `Parameter '...' not found in context`. Undefined when a
     * question was dismissed. `parsed` is the document that dsc is given.
     */
    private async parameters(run: Run, parsed: ParsedDocument): Promise<RunParameters | undefined> {
        const file = this.parametersFile(run);
        const fileArgs = file ? ['--parameters-file', file] : [];
        const fromFile: RunParameters = { args: fileArgs, shownArgs: fileArgs, file, entered: [] };

        let supplied: Record<string, unknown> = {};
        if (file) {
            const values = await readParameterValues(file).catch(() => undefined);
            if (!values) {
                // dsc reads the file itself and says what is wrong with it.
                return fromFile;
            }
            supplied = values;
        }
        const missing = missingParameters(parsed, supplied);
        if (missing.length === 0) {
            return fromFile;
        }

        const key = run.document.uri.toString();
        const remembered = this.entered.get(key) ?? new Map<string, unknown>();
        this.entered.set(key, remembered);
        const names = missing.map(spec => spec.name);
        this.log.info(`Asking for the parameters without a value: ${names.join(', ')}`);
        const answers = await askForParameters(missing, remembered);
        if (!answers) {
            this.log.info('Cancelled: a parameter was left without a value');
            return undefined;
        }

        // Older versions of dsc take the values or a file, not both, so what the file sets goes along.
        const values = { ...supplied, ...answers };
        return {
            args: ['--parameters', parametersArgument(values)],
            shownArgs: ['--parameters', parametersArgument(redactParameters(parameterSpecs(parsed), values))],
            file,
            entered: names,
        };
    }

    /** What a result says about where the parameter values came from. */
    private parametersNote(parameters: RunParameters): string {
        const file = parameters.file ? ` Parameters: ${path.basename(parameters.file)}.` : '';
        return parameters.entered.length > 0 ? `${file} Entered: ${parameters.entered.join(', ')}.` : file;
    }

    private globalArgs(): string[] {
        return ['--trace-level', getSettings().traceLevel, '--trace-format', 'plaintext'];
    }

    /**
     * Asks before a run that dsc would refuse. A document or an instance can require a security
     * context, and dsc runs the way VS Code does. `parsed` is the document that dsc is given.
     */
    private async confirmSecurityContext(run: Run, parsed: ParsedDocument, name: string): Promise<boolean> {
        const host = run.securityHost;
        if (!host) {
            return true;
        }
        const unmet = unmetSecurityRequirements(parsed, buildModel(parsed, run.knowledge), host);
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

    /** @param shownArgs What the log gets in place of `args`, when those hold the value of a secure parameter. */
    private async invoke(args: string[], input: string | undefined, cwd: string | undefined, title: string, shownArgs = args): Promise<Invocation | undefined> {
        this.log.info(`> dsc ${shownArgs.join(' ')}`);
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
                    return this.cli.run(args, { input, cwd, signal: controller.signal, onStderr: line => this.log.info(line), shownArgs });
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
        const run = await this.prepare(target);
        if (!run) {
            return;
        }
        const document = run.document;
        const name = this.baseName(document);

        // Resolving invokes nothing, so dsc doesn't check the security context for it.
        if (operation !== 'resolve' && !await this.confirmSecurityContext(run, parse(document.getText(), isJsonDocument(document)), name)) {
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

        if (operation === 'resolve' && !(run.status.canResolve || await this.cli.supportsConfigResolve())) {
            const version = run.status.dscVersion;
            void vscode.window.showWarningMessage(
                `Previewing the resolved document needs dsc 3.4.0-preview.5 or later${version ? `; this is dsc ${version}` : ''}.`,
            );
            return;
        }

        // What is asked about is the text that dsc gets, also when the document changes in the meantime.
        const text = document.getText();
        const parameters = await this.parameters(run, parse(text, isJsonDocument(document)));
        if (!parameters) {
            return;
        }
        if (parameters.file) {
            this.log.info(`Using parameters from ${parameters.file}`);
        }
        const rest: string[] = [operation === 'whatIf' ? 'set' : operation];
        if (operation === 'whatIf') {
            rest.push('--what-if');
        }

        // An unsaved document goes through stdin so that what runs is what is on screen.
        let input: string | undefined;
        if (document.isDirty || document.isUntitled || document.uri.scheme !== 'file' || document.getText() !== text) {
            rest.push('--file', '-');
            input = text;
        } else {
            rest.push('--file', document.uri.fsPath);
        }
        rest.push('--output-format', 'json');

        const start = [...this.globalArgs(), 'config'];
        const invocation = await this.invoke(
            [...start, ...parameters.args, ...rest],
            input,
            this.workingDirectory(document),
            OPERATION_TITLES[operation],
            [...start, ...parameters.shownArgs, ...rest],
        );
        if (!invocation) {
            return;
        }
        const view = buildResultView(operation, invocation.output, name, isJsonDocument(document));
        view.summary += this.parametersNote(parameters);
        if (operation === 'resolve' && this.hasSecureParameters(run)) {
            // dsc writes the values it was given into the resolved document, secure ones included.
            view.summary += ' The preview shows the values of secure parameters as plain text.';
        }
        await this.present(view, operation, name, invocation.result.code);
    }

    private hasSecureParameters(run: Run): boolean {
        const parsed = parse(run.document.getText(), isJsonDocument(run.document));
        return [...buildModel(parsed, run.knowledge).parameters.values()]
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

    /**
     * A resource as the server knows it now. What was known when the command started can be less:
     * discovery, or the lookup of this resource's schema, may have finished while dsc was running.
     */
    private async resourceNow(run: Run, type: string): Promise<ResourceInfo | undefined> {
        try {
            const context = await this.server.runContext([type]);
            return knowledgeOf(context.resources).getResource(type) ?? run.knowledge.getResource(type);
        } catch (error) {
            this.log.debug(`The DSC language server did not answer; using what was known about ${type}: ${error instanceof Error ? error.message : String(error)}`);
            return run.knowledge.getResource(type);
        }
    }

    /** Reads the current state of one instance and shows it, or writes it into the instance's properties. */
    async instanceState(mode: 'show' | 'insert', target: unknown, instancePath: unknown): Promise<void> {
        if (!Array.isArray(instancePath)) {
            return;
        }
        const run = await this.prepare(target);
        if (!run) {
            return;
        }
        const document = run.document;
        const isJson = isJsonDocument(document);
        const parsed = parse(document.getText(), isJson);
        const instance = instanceAtPath(buildModel(parsed, run.knowledge), instancePath as PathSegment[]);
        const config = instance ? buildSingleInstanceConfig(parsed, instance) : undefined;
        if (!instance || !config) {
            void vscode.window.showWarningMessage('The resource instance could not be found in the document. Save or fix the document and try again.');
            return;
        }

        // The instance is run with the directives of the document, so both can set a requirement.
        if (!await this.confirmSecurityContext(run, parse(config, true), this.baseName(document))) {
            return;
        }

        // Only what this instance needs is asked for: the parameters it reads, and those the variables read.
        const parameters = await this.parameters(run, parse(config, true));
        if (!parameters) {
            return;
        }
        const start = [...this.globalArgs(), 'config'];
        const rest = ['get', '--file', '-', '--output-format', 'json'];
        const label = `${instance.name ?? instance.type ?? 'instance'}`;
        const invocation = await this.invoke(
            [...start, ...parameters.args, ...rest],
            config,
            this.workingDirectory(document),
            `Reading the state of ${label}`,
            [...start, ...parameters.shownArgs, ...rest],
        );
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

        const resource = instance.type ? await this.resourceNow(run, instance.type) : undefined;

        // The document may have changed while dsc was running; look the instance up again.
        const current = parse(document.getText(), isJson);
        const currentInstance = instanceAtPath(buildModel(current, run.knowledge), instancePath as PathSegment[]);
        if (!currentInstance || currentInstance.name !== instance.name || currentInstance.type !== instance.type) {
            void vscode.window.showWarningMessage('The document changed while dsc was running. Nothing was inserted.');
            return;
        }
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
