// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import {
    CodeAction,
    CodeActionKind,
    CodeActionParams,
    Command,
    Diagnostic,
    DiagnosticSeverity,
    DiagnosticTag,
    Range,
    TextEdit,
} from 'vscode-languageserver';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { SERVER_COMMANDS } from '../protocol';
import { DiagnosticSpec, Severity, validate } from '../language/diagnostics';
import { buildModel } from '../language/docModel';
import { collectDocumentExpressions, isExpression } from '../language/expressions';
import { IncludeFileChecker, collectIncludePaths } from '../language/includePaths';
import { parse } from '../language/yamlDoc';
import { ExpressionParseResult } from '../types';
import { ServerContext, displayName, isDscTextDocument, isJsonTextDocument, toRange } from './context';
import { checkIncludeFiles, includeBaseDirectory, resolveIncludePath } from './documentLinks';
import { IncludeWatcher } from './includeWatcher';

export const DIAGNOSTIC_SOURCE = 'dsc';
const DEBOUNCE_MS = 350;

const SEVERITIES: Record<Severity, DiagnosticSeverity> = {
    error: DiagnosticSeverity.Error,
    warning: DiagnosticSeverity.Warning,
    information: DiagnosticSeverity.Information,
    hint: DiagnosticSeverity.Hint,
};

/** A quick fix as it travels with a problem, in the problem's `data`. */
interface Fix {
    title: string;
    edits: TextEdit[];
}

interface DiagnosticData {
    /** The version of the document the edits of the fixes were worked out for. */
    version: number;
    fixes: Fix[];
}

function dataOf(diagnostic: Diagnostic | undefined): DiagnosticData | undefined {
    const data = diagnostic?.data as Partial<DiagnosticData> | undefined;
    return data && Array.isArray(data.fixes) && typeof data.version === 'number' ? data as DiagnosticData : undefined;
}

function sameRange(a: Range, b: Range): boolean {
    return a.start.line === b.start.line && a.start.character === b.start.character
        && a.end.line === b.end.line && a.end.character === b.end.character;
}

/** Validates open configuration documents and offers quick fixes for what it finds. */
export class DiagnosticsFeature {
    private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
    private readonly controllers = new Map<string, AbortController>();
    /** What was last reported per document, for clients that don't send a problem's `data` back. */
    private readonly published = new Map<string, Diagnostic[]>();
    /** Validates a document again when a file it includes appears or disappears. */
    private readonly includes: IncludeWatcher;

    constructor(private readonly ctx: ServerContext) {
        this.includes = new IncludeWatcher(ctx.log, uri => {
            const document = ctx.documents.get(uri);
            if (document) {
                this.schedule(document);
            }
        });
    }

    dispose(): void {
        this.includes.dispose();
        for (const timer of this.timers.values()) {
            clearTimeout(timer);
        }
        this.timers.clear();
        for (const controller of this.controllers.values()) {
            controller.abort();
        }
        this.controllers.clear();
    }

    validateAll(): void {
        this.ctx.documents.all().forEach(document => this.schedule(document));
    }

    /** Forgets a document and takes its problems off the client. */
    clear(uri: string): void {
        const timer = this.timers.get(uri);
        if (timer) {
            clearTimeout(timer);
            this.timers.delete(uri);
        }
        this.controllers.get(uri)?.abort();
        this.controllers.delete(uri);
        this.includes.delete(uri);
        if (this.published.delete(uri)) {
            void this.ctx.connection.sendDiagnostics({ uri, diagnostics: [] });
        }
    }

    schedule(document: TextDocument): void {
        if (!isDscTextDocument(document)) {
            // It may have been a configuration document until its `$schema` was changed or removed.
            if (this.published.has(document.uri) || this.timers.has(document.uri)) {
                this.clear(document.uri);
            }
            return;
        }
        const uri = document.uri;
        const existing = this.timers.get(uri);
        if (existing) {
            clearTimeout(existing);
        }
        this.timers.set(uri, setTimeout(() => {
            this.timers.delete(uri);
            void this.run(uri);
        }, DEBOUNCE_MS));
    }

    /** True when the document was closed or edited since `version`. */
    private isStale(uri: string, version: number): boolean {
        return this.ctx.documents.get(uri)?.version !== version;
    }

    /**
     * The document as it is now, when there is still something to check. While a check waited, the
     * document may have been closed, or changed into something that isn't a configuration document;
     * what was reported about it before is then taken back.
     */
    private documentToCheck(uri: string): TextDocument | undefined {
        const document = this.ctx.documents.get(uri);
        if (document && !isDscTextDocument(document)) {
            this.clear(uri);
            return undefined;
        }
        return document;
    }

    private async run(uri: string): Promise<void> {
        await this.ctx.ready();
        if (!this.documentToCheck(uri)) {
            return;
        }
        const settings = this.ctx.settings();
        if (!settings.validate) {
            this.clear(uri);
            return;
        }
        this.ctx.ensureStarted();

        const host = await this.ctx.securityContext.get();
        const document = this.documentToCheck(uri);
        if (!document) {
            return;
        }

        this.controllers.get(uri)?.abort();
        const controller = new AbortController();
        this.controllers.set(uri, controller);
        const version = document.version;

        let specs: DiagnosticSpec[];
        try {
            const parsed = parse(document.getText(), isJsonTextDocument(document));
            this.resolveTypes(parsed);

            let parsedExpressions: ReadonlyMap<string, ExpressionParseResult> | undefined;
            const dscPath = settings.parseExpressions ? this.ctx.locator.find() : undefined;
            if (dscPath) {
                const expressions = collectDocumentExpressions(parsed);
                if (expressions.length > 0) {
                    parsedExpressions = await this.ctx.bridge.parseExpressions(dscPath, expressions, {
                        includeTokens: false,
                        includeAst: true,
                        signal: controller.signal,
                    });
                    if (controller.signal.aborted || this.isStale(uri, version)) {
                        return;
                    }
                }
            }

            let includeChecker: IncludeFileChecker | undefined;
            const baseDir = includeBaseDirectory(uri);
            if (baseDir) {
                const safePaths = collectIncludePaths(parsed, this.ctx.registry)
                    .filter(entry => !entry.issue)
                    .map(entry => entry.rawPath);
                const existing = safePaths.length > 0
                    ? await checkIncludeFiles(baseDir, safePaths)
                    : new Map<string, boolean>();
                if (controller.signal.aborted || this.isStale(uri, version)) {
                    return;
                }
                this.includes.set(uri, new Map(safePaths.map(rawPath => [resolveIncludePath(baseDir, rawPath), existing.get(rawPath) === true])));
                includeChecker = {
                    baseDir,
                    fileExists: (_dir, rawPath) => existing.get(rawPath) === true,
                };
            }
            specs = validate(parsed, this.ctx.registry, parsedExpressions, includeChecker, host);
        } catch (error) {
            this.ctx.log.error(`Validation of ${displayName(uri)} failed`, error);
            return;
        } finally {
            if (this.controllers.get(uri) === controller) {
                this.controllers.delete(uri);
            }
        }

        if (this.isStale(uri, version)) {
            return;
        }

        const diagnostics = specs.map(spec => {
            const diagnostic: Diagnostic = {
                range: toRange(document, spec),
                message: spec.message,
                severity: SEVERITIES[spec.severity],
                source: DIAGNOSTIC_SOURCE,
                code: spec.code,
            };
            const tags: DiagnosticTag[] = [];
            if (spec.deprecated) {
                tags.push(DiagnosticTag.Deprecated);
            }
            if (spec.unnecessary) {
                tags.push(DiagnosticTag.Unnecessary);
            }
            if (tags.length > 0) {
                diagnostic.tags = tags;
            }
            if (spec.fixes && spec.fixes.length > 0) {
                const data: DiagnosticData = {
                    version,
                    fixes: spec.fixes.map(fix => ({
                        title: fix.title,
                        edits: fix.edits.map(edit => ({ range: toRange(document, edit), newText: edit.newText })),
                    })),
                };
                diagnostic.data = data;
            }
            return diagnostic;
        });
        this.published.set(uri, diagnostics);
        void this.ctx.connection.sendDiagnostics({ uri, version, diagnostics });
    }

    /**
     * Looks up what validation needs but the registry doesn't have yet: schemas of resources that
     * were listed without one, and types that are missing from the listing altogether. Both
     * lookups notify the registry when they finish, which validates the document again.
     */
    private resolveTypes(parsed: ReturnType<typeof parse>): void {
        const registry = this.ctx.registry;
        for (const instance of buildModel(parsed, registry).instances) {
            const type = instance.type;
            if (!type || isExpression(type)) {
                continue;
            }
            const resource = registry.getResource(type);
            if (resource?.schemaState === 'unknown') {
                void registry.ensureSchema(type);
            } else if (!resource) {
                void registry.probe(type);
            }
        }
    }

    provideCodeActions(params: CodeActionParams): (CodeAction | Command)[] {
        const uri = params.textDocument.uri;
        const published = this.published.get(uri) ?? [];
        const version = this.ctx.documents.get(uri)?.version;
        const { versionedEdits: versioned, codeActionLiterals } = this.ctx.features();
        const refreshCommand = this.ctx.options().refreshCommand ?? SERVER_COMMANDS.refresh;
        const actions: (CodeAction | Command)[] = [];

        for (const diagnostic of params.context.diagnostics) {
            if (diagnostic.source !== DIAGNOSTIC_SOURCE) {
                continue;
            }
            const data = dataOf(diagnostic)
                ?? dataOf(published.find(candidate => candidate.code === diagnostic.code && sameRange(candidate.range, diagnostic.range)));
            // The edits of a fix point into the text the problem was found in. While the document
            // has changed and was not checked again, they would land somewhere else: no fix then.
            // A client that only takes commands can't be handed an edit either.
            const fixes = codeActionLiterals && data && version !== undefined && data.version === version ? data.fixes : [];
            for (const fix of fixes) {
                actions.push({
                    title: fix.title,
                    kind: CodeActionKind.QuickFix,
                    diagnostics: [diagnostic],
                    // With a version the client refuses the edit when the document changed after all.
                    edit: versioned && version !== undefined
                        ? { documentChanges: [{ textDocument: { uri, version }, edits: fix.edits }] }
                        : { changes: { [uri]: fix.edits } },
                    isPreferred: fixes.length === 1,
                });
            }
            if (diagnostic.code === 'unknownResource') {
                const command: Command = { title: 'Refresh DSC resources', command: refreshCommand };
                actions.push(codeActionLiterals
                    ? { title: command.title, kind: CodeActionKind.QuickFix, diagnostics: [diagnostic], command }
                    : command);
            }
        }
        return actions;
    }
}
