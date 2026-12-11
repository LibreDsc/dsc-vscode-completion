// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import * as path from 'path';
import * as vscode from 'vscode';
import { getSettings, isDscDocument, isJsonDocument } from '../config';
import { DscLocator } from '../discovery/dscLocator';
import { DscMcpBridge } from '../discovery/mcpBridge';
import { ResourceRegistry } from '../discovery/resourceRegistry';
import { SecurityContextProbe } from '../discovery/securityContext';
import { DiagnosticSpec, FixSpec, Severity, validate } from '../language/diagnostics';
import { buildModel } from '../language/docModel';
import { collectDocumentExpressions, isExpression } from '../language/expressions';
import { IncludeFileChecker, collectIncludePaths } from '../language/includePaths';
import { parse } from '../language/yamlDoc';
import { ExpressionParseResult, Log } from '../types';
import { checkIncludeFiles, isSupportedIncludeUri } from './documentLinks';

const SOURCE = 'dsc';
const DEBOUNCE_MS = 350;
const INCLUDE_TARGET_PATTERN = /\.(ya?ml|json)$/i;

const SEVERITIES: Record<Severity, vscode.DiagnosticSeverity> = {
    error: vscode.DiagnosticSeverity.Error,
    warning: vscode.DiagnosticSeverity.Warning,
    information: vscode.DiagnosticSeverity.Information,
    hint: vscode.DiagnosticSeverity.Hint,
};

interface StoredFix {
    range: vscode.Range;
    code: string;
    fixes: FixSpec[];
}

/** Validates open configuration documents and offers quick fixes for what it finds. */
export class DscDiagnostics implements vscode.CodeActionProvider, vscode.Disposable {
    static readonly providedCodeActionKinds = [vscode.CodeActionKind.QuickFix];

    private readonly collection = vscode.languages.createDiagnosticCollection(SOURCE);
    private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
    private readonly fixes = new Map<string, StoredFix[]>();
    private readonly controllers = new Map<string, AbortController>();
    private readonly disposables: vscode.Disposable[] = [];

    constructor(
        private readonly log: Log,
        private readonly registry: ResourceRegistry,
        private readonly locator: DscLocator,
        private readonly bridge: DscMcpBridge,
        private readonly securityContext: SecurityContextProbe,
        private readonly ensureStarted: () => void,
    ) {
        this.disposables.push(
            this.collection,
            vscode.workspace.onDidOpenTextDocument(document => this.schedule(document)),
            vscode.workspace.onDidChangeTextDocument(event => this.schedule(event.document)),
            vscode.workspace.onDidCloseTextDocument(document => this.clear(document.uri)),
            vscode.workspace.onDidSaveTextDocument(document => {
                if (isDscDocument(document) || INCLUDE_TARGET_PATTERN.test(document.fileName)) {
                    this.validateAll();
                }
            }),
            vscode.workspace.onDidCreateFiles(() => this.validateAll()),
            vscode.workspace.onDidDeleteFiles(() => this.validateAll()),
            vscode.workspace.onDidRenameFiles(() => this.validateAll()),
            vscode.workspace.onDidChangeConfiguration(event => {
                if (event.affectsConfiguration('dsc.validation') || event.affectsConfiguration('dsc.server.parseExpressions')) {
                    this.validateAll();
                }
            }),
            this.registry.onDidChange(() => this.validateAll()),
            this.bridge.onDidConnect(() => {
                const dscPath = this.locator.find();
                if (getSettings().parseExpressions && (!dscPath || !this.bridge.isParseExpressionUnsupported(dscPath))) {
                    this.validateAll();
                }
            }),
        );
        this.validateAll();
    }

    dispose(): void {
        for (const timer of this.timers.values()) {
            clearTimeout(timer);
        }
        this.timers.clear();
        for (const controller of this.controllers.values()) {
            controller.abort();
        }
        this.controllers.clear();
        this.disposables.forEach(disposable => disposable.dispose());
    }

    validateAll(): void {
        vscode.workspace.textDocuments.forEach(document => this.schedule(document));
    }

    private clear(uri: vscode.Uri): void {
        const key = uri.toString();
        const timer = this.timers.get(key);
        if (timer) {
            clearTimeout(timer);
            this.timers.delete(key);
        }
        this.controllers.get(key)?.abort();
        this.controllers.delete(key);
        this.collection.delete(uri);
        this.fixes.delete(key);
    }

    private schedule(document: vscode.TextDocument): void {
        if (!isDscDocument(document)) {
            return;
        }
        const key = document.uri.toString();
        const existing = this.timers.get(key);
        if (existing) {
            clearTimeout(existing);
        }
        this.timers.set(key, setTimeout(() => {
            this.timers.delete(key);
            void this.run(document);
        }, DEBOUNCE_MS));
    }

    private async run(document: vscode.TextDocument): Promise<void> {
        if (document.isClosed) {
            return;
        }
        const settings = getSettings();
        if (!settings.validate) {
            this.clear(document.uri);
            return;
        }
        this.ensureStarted();

        const host = await this.securityContext.get();
        if (document.isClosed) {
            return;
        }

        const key = document.uri.toString();
        this.controllers.get(key)?.abort();
        const controller = new AbortController();
        this.controllers.set(key, controller);
        const version = document.version;

        let specs: DiagnosticSpec[];
        try {
            const parsed = parse(document.getText(), isJsonDocument(document));
            this.resolveTypes(parsed);

            let parsedExpressions: ReadonlyMap<string, ExpressionParseResult> | undefined;
            const dscPath = settings.parseExpressions ? this.locator.find() : undefined;
            if (dscPath) {
                const expressions = collectDocumentExpressions(parsed);
                if (expressions.length > 0) {
                    parsedExpressions = await this.bridge.parseExpressions(dscPath, expressions, {
                        includeTokens: false,
                        includeAst: true,
                        signal: controller.signal,
                    });
                    if (controller.signal.aborted || document.isClosed || document.version !== version) {
                        return;
                    }
                }
            }

            let includeChecker: IncludeFileChecker | undefined;
            if (isSupportedIncludeUri(document.uri)) {
                const baseDir = path.dirname(document.uri.fsPath);
                const safePaths = collectIncludePaths(parsed, this.registry)
                    .filter(entry => !entry.issue)
                    .map(entry => entry.rawPath);
                const existing = safePaths.length > 0
                    ? await checkIncludeFiles(baseDir, safePaths)
                    : new Map<string, boolean>();
                if (controller.signal.aborted || document.isClosed || document.version !== version) {
                    return;
                }
                includeChecker = {
                    baseDir,
                    fileExists: (_dir, rawPath) => existing.get(rawPath) === true,
                };
            }
            specs = validate(parsed, this.registry, parsedExpressions, includeChecker, host);
        } catch (error) {
            this.log.error(`Validation of ${document.fileName} failed`, error);
            return;
        } finally {
            if (this.controllers.get(key) === controller) {
                this.controllers.delete(key);
            }
        }

        if (document.isClosed || document.version !== version) {
            return;
        }

        const stored: StoredFix[] = [];
        const diagnostics = specs.map(spec => {
            const range = new vscode.Range(document.positionAt(spec.start), document.positionAt(spec.end));
            const diagnostic = new vscode.Diagnostic(range, spec.message, SEVERITIES[spec.severity]);
            diagnostic.source = SOURCE;
            diagnostic.code = spec.code;
            const tags: vscode.DiagnosticTag[] = [];
            if (spec.deprecated) {
                tags.push(vscode.DiagnosticTag.Deprecated);
            }
            if (spec.unnecessary) {
                tags.push(vscode.DiagnosticTag.Unnecessary);
            }
            if (tags.length > 0) {
                diagnostic.tags = tags;
            }
            if (spec.fixes && spec.fixes.length > 0) {
                stored.push({ range, code: spec.code, fixes: spec.fixes });
            }
            return diagnostic;
        });
        this.collection.set(document.uri, diagnostics);
        this.fixes.set(key, stored);
    }

    /**
     * Looks up what validation needs but the registry doesn't have yet: schemas of resources that
     * were listed without one, and types that are missing from the listing altogether. Both
     * lookups notify the registry when they finish, which validates the document again.
     */
    private resolveTypes(parsed: ReturnType<typeof parse>): void {
        for (const instance of buildModel(parsed, this.registry).instances) {
            const type = instance.type;
            if (!type || isExpression(type)) {
                continue;
            }
            const resource = this.registry.getResource(type);
            if (resource?.schemaState === 'unknown') {
                void this.registry.ensureSchema(type);
            } else if (!resource) {
                void this.registry.probe(type);
            }
        }
    }

    provideCodeActions(document: vscode.TextDocument, _range: vscode.Range, context: vscode.CodeActionContext): vscode.CodeAction[] {
        const stored = this.fixes.get(document.uri.toString()) ?? [];
        const actions: vscode.CodeAction[] = [];

        for (const diagnostic of context.diagnostics) {
            if (diagnostic.source !== SOURCE) {
                continue;
            }
            const match = stored.find(candidate => candidate.code === diagnostic.code && candidate.range.isEqual(diagnostic.range));
            for (const fix of match?.fixes ?? []) {
                const action = new vscode.CodeAction(fix.title, vscode.CodeActionKind.QuickFix);
                action.diagnostics = [diagnostic];
                action.edit = new vscode.WorkspaceEdit();
                for (const edit of fix.edits) {
                    action.edit.replace(document.uri, new vscode.Range(document.positionAt(edit.start), document.positionAt(edit.end)), edit.newText);
                }
                action.isPreferred = match?.fixes.length === 1;
                actions.push(action);
            }
            if (diagnostic.code === 'unknownResource') {
                const refresh = new vscode.CodeAction('Refresh DSC resources', vscode.CodeActionKind.QuickFix);
                refresh.diagnostics = [diagnostic];
                refresh.command = { command: 'dsc.refresh', title: 'Refresh DSC resources' };
                actions.push(refresh);
            }
        }
        return actions;
    }
}
