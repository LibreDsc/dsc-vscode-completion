// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import * as vscode from 'vscode';
import { getSettings, isJsonDocument } from '../config';
import { DscLocator } from '../discovery/dscLocator';
import { ExpressionEvaluator } from '../discovery/expressionEvaluator';
import { DscMcpBridge } from '../discovery/mcpBridge';
import { ResourceRegistry } from '../discovery/resourceRegistry';
import { CompletionKind, CompletionSpec, getCompletions } from '../language/completions';
import { buildModel } from '../language/docModel';
import { expressionAt, getHover, getSignatureHelp } from '../language/hover';
import { parse, rangeOf } from '../language/yamlDoc';
import { ExpressionParseResult, Log } from '../types';

const KINDS: Record<CompletionKind, vscode.CompletionItemKind> = {
    resource: vscode.CompletionItemKind.Class,
    property: vscode.CompletionItemKind.Property,
    value: vscode.CompletionItemKind.Value,
    enum: vscode.CompletionItemKind.EnumMember,
    function: vscode.CompletionItemKind.Function,
    reference: vscode.CompletionItemKind.Reference,
    snippet: vscode.CompletionItemKind.Snippet,
};

/** How long completion waits for the schema of the resource under the cursor before answering without it. */
const SCHEMA_WAIT_MS = 2500;

function toRange(document: vscode.TextDocument, range: { start: number; end: number }): vscode.Range {
    return new vscode.Range(document.positionAt(range.start), document.positionAt(range.end));
}

function markdown(text: string | undefined): vscode.MarkdownString | undefined {
    return text ? new vscode.MarkdownString(text) : undefined;
}

/** The type of the resource instance the offset is in (the last instance that starts before it). */
function instanceTypeAt(text: string, offset: number, isJson: boolean, registry: ResourceRegistry): string | undefined {
    const parsed = parse(text, isJson);
    let found: string | undefined;
    for (const instance of buildModel(parsed, registry).instances) {
        const range = rangeOf(instance.map);
        if (range && range.start <= offset && instance.type) {
            found = instance.type;
        }
    }
    return found;
}

export class DscCompletionProvider implements vscode.CompletionItemProvider {
    static readonly triggerCharacters = [':', ' ', '[', '(', "'", '"', ',', '.'];

    constructor(
        private readonly log: Log,
        private readonly registry: ResourceRegistry,
        private readonly ensureStarted: () => void,
    ) {}

    async provideCompletionItems(
        document: vscode.TextDocument,
        position: vscode.Position,
        token: vscode.CancellationToken,
        context: vscode.CompletionContext,
    ): Promise<vscode.CompletionItem[] | undefined> {
        this.ensureStarted();
        const text = document.getText();
        const offset = document.offsetAt(position);
        const isJson = isJsonDocument(document);

        // Adapted resources are listed without a schema; fetch it when the user starts working on one.
        const type = instanceTypeAt(text, offset, isJson, this.registry);
        if (type && this.registry.getResource(type)?.schemaState === 'unknown') {
            await Promise.race([
                this.registry.ensureSchema(type),
                new Promise<void>(resolve => setTimeout(resolve, SCHEMA_WAIT_MS)),
            ]);
            if (token.isCancellationRequested) {
                return undefined;
            }
        }

        let specs: CompletionSpec[];
        try {
            specs = getCompletions(
                {
                    text,
                    offset,
                    isJson,
                    explicit: context.triggerKind === vscode.CompletionTriggerKind.Invoke,
                    triggerCharacter: context.triggerCharacter,
                },
                this.registry,
            );
        } catch (error) {
            this.log.error('Completion failed', error);
            return undefined;
        }
        if (specs.length === 0) {
            return undefined;
        }

        this.log.trace(`Providing ${specs.length} completion(s)`);
        return specs.map(spec => {
            const item = new vscode.CompletionItem(spec.label, KINDS[spec.kind]);
            item.detail = spec.detail;
            item.documentation = markdown(spec.documentation);
            item.insertText = spec.isSnippet ? new vscode.SnippetString(spec.insertText) : spec.insertText;
            item.range = toRange(document, spec.replace);
            item.filterText = spec.filterText;
            item.sortText = spec.sortText;
            item.preselect = spec.preselect;
            if (spec.deprecated) {
                item.tags = [vscode.CompletionItemTag.Deprecated];
            }
            if (spec.retrigger) {
                item.command = { command: 'editor.action.triggerSuggest', title: 'Suggest' };
            }
            return item;
        });
    }
}

export class DscHoverProvider implements vscode.HoverProvider {
    constructor(
        private readonly log: Log,
        private readonly registry: ResourceRegistry,
        private readonly locator: DscLocator,
        private readonly bridge: DscMcpBridge,
        private readonly evaluator: ExpressionEvaluator,
        private readonly ensureStarted: () => void,
    ) {}

    async provideHover(
        document: vscode.TextDocument,
        position: vscode.Position,
        token: vscode.CancellationToken,
    ): Promise<vscode.Hover | undefined> {
        this.ensureStarted();
        try {
            const parsed = parse(document.getText(), isJsonDocument(document));
            const offset = document.offsetAt(position);
            let parsedExpressions: ReadonlyMap<string, ExpressionParseResult> | undefined;
            const dscPath = getSettings().parseExpressions ? this.locator.find() : undefined;
            const expr = dscPath ? expressionAt(parsed, offset) : undefined;
            if (dscPath && expr) {
                const controller = new AbortController();
                const sub = token.onCancellationRequested(() => controller.abort());
                try {
                    parsedExpressions = await this.bridge.parseExpressions(dscPath, [expr], {
                        includeTokens: false,
                        includeAst: true,
                        signal: controller.signal,
                    });
                } finally {
                    sub.dispose();
                }
                if (token.isCancellationRequested) {
                    return undefined;
                }
            }

            const hover = getHover(parsed, offset, this.registry, parsedExpressions);
            if (!hover) {
                return undefined;
            }
            let contents = hover.contents;
            if (hover.evaluate && getSettings().hoverValues) {
                const value = await this.evaluator.describe(parsed, hover.evaluate, document.uri.scheme === 'file' ? document.uri.fsPath : undefined);
                if (token.isCancellationRequested) {
                    return undefined;
                }
                if (value) {
                    contents += `\n\n---\n\n${value}`;
                }
            }
            return new vscode.Hover(new vscode.MarkdownString(contents), toRange(document, hover.range));
        } catch (error) {
            this.log.error('Hover failed', error);
            return undefined;
        }
    }
}

export class DscSignatureHelpProvider implements vscode.SignatureHelpProvider {
    static readonly triggerCharacters = ['(', ','];

    constructor(
        private readonly log: Log,
        private readonly registry: ResourceRegistry,
    ) {}

    provideSignatureHelp(document: vscode.TextDocument, position: vscode.Position): vscode.SignatureHelp | undefined {
        try {
            const spec = getSignatureHelp(document.getText(), document.offsetAt(position), isJsonDocument(document), this.registry);
            if (!spec) {
                return undefined;
            }
            const signature = new vscode.SignatureInformation(spec.label, markdown(spec.documentation));
            signature.parameters = spec.parameters.map(range => new vscode.ParameterInformation([range.start, range.end]));
            const help = new vscode.SignatureHelp();
            help.signatures = [signature];
            help.activeSignature = 0;
            help.activeParameter = spec.activeParameter;
            return help;
        } catch (error) {
            this.log.error('Signature help failed', error);
            return undefined;
        }
    }
}
