// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import {
    CancellationToken,
    CompletionItem,
    CompletionItemKind,
    CompletionItemTag,
    CompletionParams,
    CompletionTriggerKind,
    Hover,
    HoverParams,
    InsertTextFormat,
    InsertTextMode,
    MarkupContent,
    MarkupKind,
    SignatureHelp,
    SignatureHelpParams,
} from 'vscode-languageserver';
import { ResourceRegistry } from '../discovery/resourceRegistry';
import { CompletionKind, CompletionSpec, getCompletions } from '../language/completions';
import { buildModel } from '../language/docModel';
import { expressionAt, getHover, getSignatureHelp } from '../language/hover';
import { markdownToPlainText } from '../language/markdown';
import { snippetToPlainText } from '../language/snippets';
import { parse, rangeOf } from '../language/yamlDoc';
import { ExpressionParseResult } from '../types';
import { ClientFeatures } from './clientFeatures';
import { ServerContext, isDscTextDocument, isJsonTextDocument, localFilePath, toRange } from './context';

export const COMPLETION_TRIGGER_CHARACTERS = [':', ' ', '[', '(', "'", '"', ',', '.'];
export const SIGNATURE_TRIGGER_CHARACTERS = ['(', ','];

const KINDS: Record<CompletionKind, CompletionItemKind> = {
    resource: CompletionItemKind.Class,
    property: CompletionItemKind.Property,
    value: CompletionItemKind.Value,
    enum: CompletionItemKind.EnumMember,
    function: CompletionItemKind.Function,
    reference: CompletionItemKind.Reference,
    snippet: CompletionItemKind.Snippet,
};

/** How long completion waits for the schema of the resource under the cursor before answering without it. */
const SCHEMA_WAIT_MS = 2500;

/** Text that was written as Markdown, in the form the client takes: as it is, or as plain text. */
function markup(text: string, asMarkdown: boolean): MarkupContent {
    return asMarkdown
        ? { kind: MarkupKind.Markdown, value: text }
        : { kind: MarkupKind.PlainText, value: markdownToPlainText(text) };
}

function optionalMarkup(text: string | undefined, asMarkdown: boolean): MarkupContent | undefined {
    return text ? markup(text, asMarkdown) : undefined;
}

/** Aborts when the client cancels the request, for the calls to dsc that take an `AbortSignal`. */
function abortOn(token: CancellationToken): { signal: AbortSignal; dispose(): void } {
    const controller = new AbortController();
    const subscription = token.onCancellationRequested(() => controller.abort());
    return { signal: controller.signal, dispose: () => subscription.dispose() };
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

/**
 * The text of a suggestion with its lines indented for the client. The lines after the first are
 * written relative to the line the suggestion is inserted on, so the indentation of that line has
 * to be added, by the client or here:
 *
 * - A client that can be told to add it is told to.
 * - A client that takes the text as it is gets it with the indentation in it.
 * - A client that says nothing adds it to snippets, which is how snippets work everywhere, and
 *   can't be counted on to do so for plain text.
 */
export function indentInsertedText(
    text: string,
    lineIndent: string,
    isSnippet: boolean,
    features: Pick<ClientFeatures, 'insertTextModes' | 'defaultInsertTextMode'>,
): { text: string; mode?: InsertTextMode } {
    if (!text.includes('\n')) {
        return { text };
    }
    if (features.insertTextModes.includes(InsertTextMode.adjustIndentation)) {
        return { text, mode: InsertTextMode.adjustIndentation };
    }
    const indented = text.replace(/\n/g, `\n${lineIndent}`);
    if (features.insertTextModes.includes(InsertTextMode.asIs)) {
        return { text: indented, mode: InsertTextMode.asIs };
    }
    const byClient = features.defaultInsertTextMode === undefined
        ? isSnippet
        : features.defaultInsertTextMode === InsertTextMode.adjustIndentation;
    return { text: byClient ? text : indented };
}

export async function provideCompletion(ctx: ServerContext, params: CompletionParams, token: CancellationToken): Promise<CompletionItem[] | null> {
    const document = ctx.documents.get(params.textDocument.uri);
    if (!document || !isDscTextDocument(document)) {
        return null;
    }
    await ctx.ready();
    ctx.ensureStarted();
    const text = document.getText();
    const offset = document.offsetAt(params.position);
    const isJson = isJsonTextDocument(document);

    // Adapted resources are listed without a schema; fetch it when the user starts working on one.
    const type = instanceTypeAt(text, offset, isJson, ctx.registry);
    if (type && ctx.registry.getResource(type)?.schemaState === 'unknown') {
        await Promise.race([
            ctx.registry.ensureSchema(type),
            new Promise<void>(resolve => setTimeout(resolve, SCHEMA_WAIT_MS)),
        ]);
        if (token.isCancellationRequested) {
            return null;
        }
    }

    let specs: CompletionSpec[];
    try {
        specs = getCompletions(
            {
                text,
                offset,
                isJson,
                // A client that sends no context asked on the user's behalf.
                explicit: (params.context?.triggerKind ?? CompletionTriggerKind.Invoked) === CompletionTriggerKind.Invoked,
                triggerCharacter: params.context?.triggerCharacter,
            },
            ctx.registry,
        );
    } catch (error) {
        ctx.log.error('Completion failed', error);
        return null;
    }
    if (specs.length === 0) {
        return null;
    }

    ctx.log.trace(`Providing ${specs.length} completion(s)`);
    const retriggerCommand = ctx.options().retriggerCommand;
    // A client that can't insert snippets would write the tab stops and placeholders out as text.
    const features = ctx.features();
    const { snippets, completionMarkdown, completionTags } = features;
    return specs.map(spec => {
        const asSnippet = spec.isSnippet === true && snippets;
        const range = toRange(document, spec.replace);
        const beforeRange = document.getText({ start: { line: range.start.line, character: 0 }, end: range.start });
        const inserted = indentInsertedText(
            spec.isSnippet && !snippets ? snippetToPlainText(spec.insertText) : spec.insertText,
            /^[ \t]*/.exec(beforeRange)?.[0] ?? '',
            asSnippet,
            features,
        );
        const item: CompletionItem = {
            label: spec.label,
            kind: KINDS[spec.kind],
            detail: spec.detail,
            documentation: optionalMarkup(spec.documentation, completionMarkdown),
            insertTextFormat: asSnippet ? InsertTextFormat.Snippet : InsertTextFormat.PlainText,
            textEdit: { range, newText: inserted.text },
            filterText: spec.filterText,
            sortText: spec.sortText,
            preselect: spec.preselect,
        };
        if (inserted.mode !== undefined) {
            item.insertTextMode = inserted.mode;
        }
        if (spec.deprecated) {
            if (completionTags) {
                item.tags = [CompletionItemTag.Deprecated];
            } else {
                // What clients took before there were tags.
                item.deprecated = true;
            }
        }
        if (spec.retrigger && retriggerCommand) {
            item.command = { command: retriggerCommand, title: 'Suggest' };
        }
        return item;
    });
}

export async function provideHover(ctx: ServerContext, params: HoverParams, token: CancellationToken): Promise<Hover | null> {
    const document = ctx.documents.get(params.textDocument.uri);
    if (!document || !isDscTextDocument(document)) {
        return null;
    }
    await ctx.ready();
    ctx.ensureStarted();
    try {
        const settings = ctx.settings();
        const parsed = parse(document.getText(), isJsonTextDocument(document));
        const offset = document.offsetAt(params.position);
        let parsedExpressions: ReadonlyMap<string, ExpressionParseResult> | undefined;
        const dscPath = settings.parseExpressions ? ctx.locator.find() : undefined;
        const expr = dscPath ? expressionAt(parsed, offset) : undefined;
        if (dscPath && expr) {
            const abort = abortOn(token);
            try {
                parsedExpressions = await ctx.bridge.parseExpressions(dscPath, [expr], {
                    includeTokens: false,
                    includeAst: true,
                    signal: abort.signal,
                });
            } finally {
                abort.dispose();
            }
            if (token.isCancellationRequested) {
                return null;
            }
        }

        const hover = getHover(parsed, offset, ctx.registry, parsedExpressions);
        if (!hover) {
            return null;
        }
        let contents = hover.contents;
        if (hover.evaluate && settings.hoverValues) {
            const value = await ctx.evaluator.describe(parsed, hover.evaluate, localFilePath(document.uri));
            if (token.isCancellationRequested) {
                return null;
            }
            if (value) {
                contents += `\n\n---\n\n${value}`;
            }
        }
        return { contents: markup(contents, ctx.features().hoverMarkdown), range: toRange(document, hover.range) };
    } catch (error) {
        ctx.log.error('Hover failed', error);
        return null;
    }
}

export function provideSignatureHelp(ctx: ServerContext, params: SignatureHelpParams): SignatureHelp | null {
    const document = ctx.documents.get(params.textDocument.uri);
    if (!document || !isDscTextDocument(document)) {
        return null;
    }
    try {
        const spec = getSignatureHelp(document.getText(), document.offsetAt(params.position), isJsonTextDocument(document), ctx.registry);
        if (!spec) {
            return null;
        }
        // A parameter is pointed out by where it is in the label, or by its text for a client that can't take that.
        const { parameterOffsets: offsets, signatureMarkdown } = ctx.features();
        return {
            signatures: [{
                label: spec.label,
                documentation: optionalMarkup(spec.documentation, signatureMarkdown),
                parameters: spec.parameters.map(range => ({
                    label: offsets ? [range.start, range.end] : spec.label.substring(range.start, range.end),
                })),
            }],
            activeSignature: 0,
            activeParameter: spec.activeParameter,
        };
    } catch (error) {
        ctx.log.error('Signature help failed', error);
        return null;
    }
}
