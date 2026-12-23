// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import { CancellationToken, SemanticTokens, SemanticTokensBuilder, SemanticTokensLegend, SemanticTokensParams } from 'vscode-languageserver';
import { collectDocumentExpressions } from '../language/expressions';
import {
    SEMANTIC_TOKEN_MODIFIERS,
    SEMANTIC_TOKEN_TYPES,
    SemanticTokenModifier,
    SemanticTokenType,
    getSemanticTokens,
} from '../language/semanticTokens';
import { parse } from '../language/yamlDoc';
import { ExpressionParseResult } from '../types';
import { ServerContext, displayName, isDscTextDocument, isJsonTextDocument } from './context';

export const SEMANTIC_TOKENS_LEGEND: SemanticTokensLegend = {
    tokenTypes: [...SEMANTIC_TOKEN_TYPES],
    tokenModifiers: [...SEMANTIC_TOKEN_MODIFIERS],
};

const TYPE_INDEX = new Map<SemanticTokenType, number>(SEMANTIC_TOKEN_TYPES.map((type, index) => [type, index]));
const MODIFIER_MASK = new Map<SemanticTokenModifier, number>(
    SEMANTIC_TOKEN_MODIFIERS.map((modifier, index) => [modifier, 1 << index]),
);

/** Semantic syntax highlighting inside DSC configuration expressions. */
export async function provideSemanticTokens(ctx: ServerContext, params: SemanticTokensParams, token: CancellationToken): Promise<SemanticTokens | null> {
    const builder = new SemanticTokensBuilder();
    const document = ctx.documents.get(params.textDocument.uri);
    if (!document || !isDscTextDocument(document)) {
        return builder.build();
    }
    await ctx.ready();
    const settings = ctx.settings();
    if (!settings.semanticHighlighting) {
        return builder.build();
    }
    ctx.ensureStarted();
    if (token.isCancellationRequested) {
        return null;
    }

    try {
        const parsed = parse(document.getText(), isJsonTextDocument(document));
        let parsedExpressions: ReadonlyMap<string, ExpressionParseResult> | undefined;
        const dscPath = settings.parseExpressions ? ctx.locator.find() : undefined;
        if (dscPath) {
            const expressions = collectDocumentExpressions(parsed);
            if (expressions.length > 0) {
                const controller = new AbortController();
                const subscription = token.onCancellationRequested(() => controller.abort());
                try {
                    parsedExpressions = await ctx.bridge.parseExpressions(dscPath, expressions, {
                        includeTokens: true,
                        includeAst: false,
                        signal: controller.signal,
                    });
                } finally {
                    subscription.dispose();
                }
                if (token.isCancellationRequested) {
                    return null;
                }
            }
        }

        for (const spec of getSemanticTokens(parsed, ctx.registry, parsedExpressions)) {
            const typeIndex = TYPE_INDEX.get(spec.type);
            if (typeIndex === undefined) {
                continue;
            }
            let modifierMask = 0;
            for (const modifier of spec.modifiers) {
                modifierMask |= MODIFIER_MASK.get(modifier) ?? 0;
            }
            builder.push(spec.line, spec.startChar, spec.length, typeIndex, modifierMask);
        }
        return builder.build();
    } catch (error) {
        ctx.log.error(`Semantic tokenization of ${displayName(document.uri)} failed`, error);
        return null;
    }
}
