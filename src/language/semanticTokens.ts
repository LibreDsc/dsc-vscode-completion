// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import { DscKnowledge, ExpressionParseResult } from '../types';
import { buildModel } from './docModel';
import { EXPRESSION_SECTIONS, isExpression, tokenizeExpression } from './expressions';
import { isScalar, ParsedDocument, valueOffsetMapper, walk } from './yamlDoc';

export const SEMANTIC_TOKEN_TYPES = [
    'dscExpressionBracket',
    'dscExpressionPunctuation',
    'dscExpressionNamespace',
    'type',
    'dscExpressionFunction',
    'parameter',
    'variable',
    'dscExpressionProperty',
    'string',
    'number',
    'keyword',
] as const;

export const SEMANTIC_TOKEN_MODIFIERS = [
    'defaultLibrary',
] as const;

export type SemanticTokenType = (typeof SEMANTIC_TOKEN_TYPES)[number];
export type SemanticTokenModifier = (typeof SEMANTIC_TOKEN_MODIFIERS)[number];

export interface SemanticTokenSpec {
    line: number;
    startChar: number;
    length: number;
    type: SemanticTokenType;
    modifiers: SemanticTokenModifier[];
}

function referenceRole(callName: string | undefined, argIndex: number | undefined): SemanticTokenType | undefined {
    if (callName === 'parameters' && argIndex === 0) {
        return 'parameter';
    }
    if (callName === 'variables' && argIndex === 0) {
        return 'variable';
    }
    if (callName === 'resourceId') {
        if (argIndex === 0) {
            return 'type';
        }
        if (argIndex === 1) {
            return 'variable';
        }
    }
    return undefined;
}

export function getSemanticTokens(
    parsed: ParsedDocument,
    knowledge: DscKnowledge,
    parsedExpressions?: ReadonlyMap<string, ExpressionParseResult>,
): SemanticTokenSpec[] {
    const model = buildModel(parsed, knowledge);
    const builtinNames = new Set(knowledge.getFunctions().map(fn => fn.name));
    const userNames = new Set(model.userFunctions.map(fn => fn.name));
    const rawTokens: SemanticTokenSpec[] = [];

    const pushDocSpan = (
        docStart: number,
        docEnd: number,
        type: SemanticTokenType,
        modifiers: SemanticTokenModifier[] = [],
    ): void => {
        if (docEnd <= docStart) {
            return;
        }
        const startPos = parsed.lines.positionAt(docStart);
        const endPos = parsed.lines.positionAt(docEnd);
        if (startPos.line === endPos.line) {
            const length = endPos.character - startPos.character;
            if (length > 0) {
                rawTokens.push({ line: startPos.line, startChar: startPos.character, length, type, modifiers });
            }
            return;
        }

        for (let line = startPos.line; line <= endPos.line; line++) {
            const lineStartOffset = parsed.lines.lineStart(line);
            const lineEndOffset = parsed.lines.lineEnd(line);
            let segStart = line === startPos.line ? docStart : lineStartOffset;
            const segEnd = line === endPos.line ? Math.min(docEnd, lineEndOffset) : lineEndOffset;
            if (line > startPos.line) {
                const text = parsed.text.slice(segStart, segEnd);
                const leading = (text.match(/^[ \t]*/) ?? [''])[0].length;
                segStart += leading;
            }
            const length = segEnd - segStart;
            if (length > 0) {
                rawTokens.push({
                    line,
                    startChar: segStart - lineStartOffset,
                    length,
                    type,
                    modifiers,
                });
            }
        }
    };

    walk(parsed, (node, path) => {
        if (!EXPRESSION_SECTIONS.has(String(path[0]))) {
            return;
        }
        if (!isScalar(node) || !isExpression(node.value)) {
            return;
        }
        const value = node.value as string;
        const mapper = valueOffsetMapper(parsed, node);
        if (!mapper) {
            return;
        }

        const pushValueSpan = (
            valStart: number,
            valEnd: number,
            type: SemanticTokenType,
            modifiers: SemanticTokenModifier[] = [],
        ): void => {
            if (valEnd <= valStart) {
                return;
            }
            pushDocSpan(mapper(valStart), mapper(valEnd), type, modifiers);
        };

        const serverResult = parsedExpressions?.get(value);
        if (serverResult && !serverResult.isExpression) {
            return;
        }
        const tokens = serverResult?.tokens ?? tokenizeExpression(value);
        if (!Array.isArray(tokens)) {
            return;
        }

        for (const token of tokens) {
            if (
                !token
                || typeof token !== 'object'
                || !Number.isInteger(token.start)
                || !Number.isInteger(token.end)
                || token.start < 0
                || token.end <= token.start
                || token.end > value.length
            ) {
                continue;
            }
            switch (token.kind) {
                case 'bracket':
                    pushValueSpan(token.start, token.end, token.outer ? 'dscExpressionBracket' : 'dscExpressionPunctuation');
                    break;
                case 'paren':
                case 'comma':
                case 'dot':
                case 'other':
                case 'unknown':
                    pushValueSpan(token.start, token.end, 'dscExpressionPunctuation');
                    break;
                case 'namespace':
                    pushValueSpan(token.start, token.end, 'dscExpressionNamespace');
                    break;
                case 'function': {
                    const name = typeof token.callName === 'string' ? token.callName : value.slice(token.start, token.end);
                    const isBuiltin = builtinNames.has(name) && !userNames.has(name);
                    pushValueSpan(token.start, token.end, 'dscExpressionFunction', isBuiltin ? ['defaultLibrary'] : []);
                    break;
                }
                case 'property':
                    pushValueSpan(token.start, token.end, 'dscExpressionProperty');
                    break;
                case 'number':
                    pushValueSpan(token.start, token.end, 'number');
                    break;
                case 'boolean':
                    pushValueSpan(token.start, token.end, 'keyword');
                    break;
                case 'string': {
                    const role = referenceRole(
                        typeof token.callName === 'string' ? token.callName : undefined,
                        typeof token.argIndex === 'number' && Number.isInteger(token.argIndex) ? token.argIndex : undefined,
                    );
                    if (role) {
                        const closed = token.end - token.start >= 2 && value[token.end - 1] === "'";
                        const innerStart = token.start + 1;
                        const innerEnd = closed ? token.end - 1 : token.end;
                        if (innerEnd > innerStart) {
                            pushValueSpan(token.start, innerStart, 'string');
                            pushValueSpan(innerStart, innerEnd, role);
                            if (closed) {
                                pushValueSpan(innerEnd, token.end, 'string');
                            }
                            break;
                        }
                    }
                    pushValueSpan(token.start, token.end, 'string');
                    break;
                }
            }
        }
    });

    rawTokens.sort((a, b) => a.line - b.line || a.startChar - b.startChar || a.length - b.length);
    const result: SemanticTokenSpec[] = [];
    for (const token of rawTokens) {
        const prev = result[result.length - 1];
        if (prev && prev.line === token.line && token.startChar < prev.startChar + prev.length) {
            continue;
        }
        result.push(token);
    }
    return result;
}
