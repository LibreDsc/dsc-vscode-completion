// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import { OffsetRange, PathSegment } from '../types';
import { ExpressionCursor, analyzeExpressionPrefix } from './expressions';
import { LineIndex } from './text';
import { ParsedDocument, isMap, isPair, isScalar, isSeq, keyOf, mapKeys, getNode, parse } from './yamlDoc';

const MARKER = '__dsc_cursor__';

export interface ExpressionContext {
    /** Analysis of the expression text that precedes the cursor. */
    cursor: ExpressionCursor;
    /** Range in the document that a completion for the item under the cursor replaces. */
    replace: OffsetRange;
    /** The replaced name is already followed by `(`, so a function completion must not add its own. */
    followedByParen: boolean;
}

/** Where the cursor is in a configuration document, in terms the completion engine can use. */
export interface CursorContext {
    /**
     * The document as parsed for this request. For YAML the current line is patched so that it
     * parses even while it is being typed; the paths are the same as in the real document.
     */
    parsed: ParsedDocument;
    role: 'key' | 'value';
    /** `key`: path of the mapping the key goes in. `value`: path of the value. */
    path: PathSegment[];
    /** Text typed so far, without an opening quote. */
    partial: string;
    /** Range a completion replaces, excluding quotes. */
    replace: OffsetRange;
    /** Range of the whole value including quotes (value role only). */
    valueRange: OffsetRange;
    /** The opening quote the user typed, if any. */
    quote: '"' | "'" | '';
    hasClosingQuote: boolean;
    /** Key role: the line already has a `:` after the cursor, so only the name must be replaced. */
    hasColon: boolean;
    /** Value role: the cursor is directly behind the `:` of the key, so a value needs a space first. */
    needsLeadingSpace: boolean;
    /** Keys already present in the mapping the cursor is in. */
    siblingKeys: string[];
    /** Width of the current line's indentation. */
    lineIndent: number;
    /** Column where the key starts (after any `- ` sequence markers). */
    keyColumn: number;
    /** The cursor is on the first key of a new sequence item (`- |`). */
    newItem: boolean;
    isJson: boolean;
    expression?: ExpressionContext;
}

export function getCursorContext(text: string, offset: number, isJson: boolean): CursorContext | undefined {
    return isJson ? jsonContext(text, offset) : yamlContext(text, offset);
}

// ----------------------------------------------------------------------------
// YAML (block style)
// ----------------------------------------------------------------------------

function findMarker(parsed: ParsedDocument): { role: 'key' | 'value'; path: PathSegment[] } | undefined {
    const visit = (node: unknown, path: PathSegment[], depth: number): { role: 'key' | 'value'; path: PathSegment[] } | undefined => {
        if (depth > 64) {
            return undefined;
        }
        if (isMap(node)) {
            for (const item of node.items) {
                if (!isPair(item)) {
                    continue;
                }
                const name = keyOf(item);
                if (name !== undefined && name.includes(MARKER)) {
                    return { role: 'key', path };
                }
                if (name !== undefined) {
                    const found = visit(item.value, [...path, name], depth + 1);
                    if (found) {
                        return found;
                    }
                }
            }
        } else if (isSeq(node)) {
            for (let index = 0; index < node.items.length; index++) {
                const found = visit(node.items[index], [...path, index], depth + 1);
                if (found) {
                    return found;
                }
            }
        } else if (isScalar(node) && typeof node.value === 'string' && node.value.includes(MARKER)) {
            return { role: 'value', path };
        }
        return undefined;
    };
    return visit(parsed.doc.contents, [], 0);
}

function expressionContext(partial: string, quote: string, offset: number, suffix: string): ExpressionContext | undefined {
    if (!partial.startsWith('[') || partial.startsWith('[[')) {
        return undefined;
    }
    // In a single-quoted YAML scalar the quotes of the expression's own strings are doubled.
    const prefix = quote === "'" ? partial.replace(/''/g, "'") : partial;
    const cursor = analyzeExpressionPrefix(prefix);
    let after = 0;
    if (cursor.kind === 'function') {
        after = (suffix.match(/^[_a-zA-Z0-9.]*/) ?? [''])[0].length;
    } else if (cursor.kind === 'string') {
        after = (suffix.match(/^[^'"\])]*/) ?? [''])[0].length;
    } else if (cursor.kind === 'member') {
        after = (suffix.match(/^[a-zA-Z0-9_-]*/) ?? [''])[0].length;
    }
    return {
        cursor,
        replace: { start: offset - cursor.partial.length, end: offset + after },
        followedByParen: cursor.kind === 'function' && /^\s*\(/.test(suffix.slice(after)),
    };
}

function yamlContext(text: string, offset: number): CursorContext | undefined {
    const lines = new LineIndex(text);
    const position = lines.positionAt(offset);
    const lineStart = lines.lineStart(position.line);
    const line = lines.lineText(position.line);
    const prefix = line.slice(0, position.character);
    const suffix = line.slice(position.character);

    if (/^\s*#/.test(line)) {
        return undefined;
    }

    const lead = prefix.match(/^(\s*)((?:-\s+)*)/) ?? ['', '', ''];
    const lineIndent = lead[1].length;
    const dashes = lead[2];
    const keyColumn = lead[0].length;
    const rest = prefix.slice(keyColumn);
    if (rest === '-') {
        return undefined;
    }

    let role: 'key' | 'value' = 'key';
    let valueColumn = keyColumn;
    const keyValue = rest.match(/^("[^"]*"|'[^']*'|[^\s"'#][^:#]*?)\s*:(?:\s+|$)/);
    if (keyValue) {
        role = 'value';
        valueColumn = keyColumn + keyValue[0].length;
    } else if (dashes && /^["'[]/.test(rest)) {
        role = 'value';
    }

    let patchedLine: string;
    let hasColon = false;
    if (role === 'value') {
        const head = line.slice(0, valueColumn);
        patchedLine = head + (/\s$/.test(head) || head.length === 0 ? '' : ' ') + MARKER;
    } else {
        const tail = suffix.match(/^[^\s:#]*(\s*:.*)$/);
        hasColon = !!tail;
        patchedLine = line.slice(0, keyColumn) + MARKER + (tail ? tail[1] : ':');
    }

    const patched = text.slice(0, lineStart) + patchedLine + text.slice(lines.lineEnd(position.line));
    const parsed = parse(patched, false);
    const marker = findMarker(parsed);
    if (!marker) {
        return undefined;
    }

    // A line we took for a key can turn out to continue a scalar value; trust the parser.
    role = marker.role;

    const typed = line.slice(valueColumn, position.character);
    const quote = role === 'value' && (typed[0] === '"' || typed[0] === "'") ? (typed[0] as '"' | "'") : '';
    const partial = role === 'value' ? typed.slice(quote ? 1 : 0) : rest;

    let replace: OffsetRange;
    let valueRange: OffsetRange;
    let hasClosingQuote = false;
    if (role === 'key') {
        const after = (suffix.match(/^[^\s:#]*/) ?? [''])[0].length;
        replace = { start: lineStart + keyColumn, end: offset + after };
        valueRange = replace;
    } else if (quote) {
        const closing = suffix.indexOf(quote);
        hasClosingQuote = closing >= 0;
        const innerEnd = offset + (hasClosingQuote ? closing : suffix.replace(/\s+$/, '').length);
        replace = { start: lineStart + valueColumn + 1, end: innerEnd };
        valueRange = { start: lineStart + valueColumn, end: innerEnd + (hasClosingQuote ? 1 : 0) };
    } else {
        const after = (suffix.match(/^.*?(?=\s+#|\s*$)/) ?? [''])[0].length;
        replace = { start: lineStart + valueColumn, end: offset + after };
        valueRange = replace;
    }

    const siblingKeys = role === 'key'
        ? mapKeys(getNode(parsed, marker.path)).filter(key => !key.includes(MARKER))
        : [];

    return {
        parsed,
        role,
        path: marker.path,
        partial,
        replace,
        valueRange,
        quote,
        hasClosingQuote,
        hasColon,
        needsLeadingSpace: role === 'value' && !!keyValue && prefix.endsWith(':'),
        siblingKeys,
        lineIndent,
        keyColumn,
        newItem: role === 'key' && dashes.length > 0,
        isJson: false,
        expression: role === 'value' ? expressionContext(partial, quote, offset, suffix) : undefined,
    };
}

// ----------------------------------------------------------------------------
// JSON
// ----------------------------------------------------------------------------

interface JsonFrame {
    kind: 'object' | 'array';
    key?: string;
    index: number;
    state: 'key' | 'colon' | 'value' | 'comma';
}

function jsonContext(text: string, offset: number): CursorContext | undefined {
    const frames: JsonFrame[] = [];
    const top = (): JsonFrame | undefined => frames[frames.length - 1];
    const valueDone = (): void => {
        const frame = top();
        if (frame) {
            frame.state = 'comma';
        }
    };
    const pathOf = (includeCurrent: boolean): PathSegment[] => {
        const path: PathSegment[] = [];
        frames.forEach((frame, depth) => {
            if (depth === frames.length - 1 && !includeCurrent) {
                return;
            }
            if (frame.kind === 'array') {
                path.push(frame.index);
            } else if (frame.key !== undefined) {
                path.push(frame.key);
            }
        });
        return path;
    };

    const lines = new LineIndex(text);
    const position = lines.positionAt(offset);
    const lineText = lines.lineText(position.line);
    const lineIndent = (lineText.match(/^\s*/) ?? [''])[0].length;

    const build = (role: 'key' | 'value', partial: string, replace: OffsetRange, quote: '"' | '', hasClosingQuote: boolean): CursorContext => {
        const parsed = parse(text, true);
        const path = pathOf(role === 'value');
        const valueRange = quote
            ? { start: replace.start - 1, end: replace.end + (hasClosingQuote ? 1 : 0) }
            : replace;
        const suffix = text.slice(offset, lines.lineEnd(position.line));
        return {
            parsed,
            role,
            path,
            partial,
            replace,
            valueRange,
            quote,
            hasClosingQuote,
            hasColon: role === 'key' && /^[^"]*"\s*:/.test(suffix),
            needsLeadingSpace: false,
            siblingKeys: role === 'key' ? mapKeys(getNode(parsed, path)).filter(key => key !== partial) : [],
            lineIndent,
            keyColumn: lineIndent,
            newItem: false,
            isJson: true,
            expression: role === 'value' && quote ? expressionContext(partial, quote, offset, suffix) : undefined,
        };
    };

    let i = 0;
    while (i < offset) {
        const ch = text[i];
        if (ch === '"') {
            const start = i;
            i++;
            let content = '';
            let closed = false;
            while (i < text.length) {
                if (text[i] === '\\') {
                    content += text[i + 1] ?? '';
                    i += 2;
                    continue;
                }
                if (text[i] === '"') {
                    closed = true;
                    break;
                }
                if (text[i] === '\n' || text[i] === '\r') {
                    break;
                }
                content += text[i];
                i++;
            }
            const end = i;
            if (offset <= end) {
                // The cursor is inside this string.
                const frame = top();
                if (!frame) {
                    return undefined;
                }
                const partial = text.slice(start + 1, offset);
                const role = frame.kind === 'object' && frame.state === 'key' ? 'key' : 'value';
                return build(role, partial, { start: start + 1, end }, '"', closed);
            }
            i = closed ? end + 1 : end;
            const frame = top();
            if (frame && frame.kind === 'object' && frame.state === 'key') {
                frame.key = content;
                frame.state = 'colon';
            } else {
                valueDone();
            }
        } else if (ch === '{') {
            frames.push({ kind: 'object', index: 0, state: 'key' });
            i++;
        } else if (ch === '[') {
            frames.push({ kind: 'array', index: 0, state: 'value' });
            i++;
        } else if (ch === '}' || ch === ']') {
            frames.pop();
            valueDone();
            i++;
        } else if (ch === ':') {
            const frame = top();
            if (frame) {
                frame.state = 'value';
            }
            i++;
        } else if (ch === ',') {
            const frame = top();
            if (frame) {
                if (frame.kind === 'array') {
                    frame.index++;
                    frame.state = 'value';
                } else {
                    frame.key = undefined;
                    frame.state = 'key';
                }
            }
            i++;
        } else if (/\s/.test(ch)) {
            i++;
        } else {
            const start = i;
            while (i < text.length && !/[\s,\]}]/.test(text[i])) {
                i++;
            }
            if (offset <= i) {
                const frame = top();
                if (frame && frame.kind === 'object' && frame.state === 'key') {
                    return build('key', text.slice(start, offset), { start, end: i }, '', false);
                }
                if (!frame || frame.state !== 'value') {
                    return undefined;
                }
                return build('value', text.slice(start, offset), { start, end: i }, '', false);
            }
            valueDone();
        }
    }

    const frame = top();
    if (!frame) {
        return undefined;
    }
    if (frame.kind === 'object' && frame.state === 'key') {
        return build('key', '', { start: offset, end: offset }, '', false);
    }
    if (frame.state === 'value') {
        return build('value', '', { start: offset, end: offset }, '', false);
    }
    return undefined;
}
