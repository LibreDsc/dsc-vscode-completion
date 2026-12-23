// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import { Alias, Document, Node, Pair, Scalar, YAMLMap, YAMLSeq, isAlias, isMap, isPair, isScalar, isSeq, parseDocument, visit } from 'yaml';
import { OffsetRange, PathSegment } from '../types';
import { LineIndex } from './text';

/**
 * A configuration document parsed into a tree with source ranges. JSON documents go through the
 * same parser: JSON is a subset of YAML flow syntax, so one code path serves both formats.
 */
export interface ParsedDocument {
    text: string;
    doc: Document.Parsed;
    lines: LineIndex;
    isJson: boolean;
}

/**
 * Masks `//` and `/* ... * /` comments in JSONC with spaces while preserving line endings and
 * character offsets so the YAML parser never merges leading comments into mapping keys.
 */
function maskJsoncComments(text: string): string {
    let out = '';
    let i = 0;
    let inString = false;
    let lastFlush = 0;

    while (i < text.length) {
        const ch = text[i];
        if (inString) {
            if (ch === '\\') {
                i += 2;
                continue;
            }
            if (ch === '"') {
                inString = false;
            }
            i++;
            continue;
        }
        if (ch === '"') {
            inString = true;
            i++;
            continue;
        }
        if (ch === '/' && text[i + 1] === '/') {
            out += text.slice(lastFlush, i);
            const start = i;
            i += 2;
            while (i < text.length && text[i] !== '\n' && text[i] !== '\r') {
                i++;
            }
            out += ' '.repeat(i - start);
            lastFlush = i;
            continue;
        }
        if (ch === '/' && text[i + 1] === '*') {
            out += text.slice(lastFlush, i);
            i += 2;
            out += '  ';
            while (i < text.length) {
                if (text[i] === '*' && text[i + 1] === '/') {
                    out += '  ';
                    i += 2;
                    break;
                }
                out += text[i] === '\r' || text[i] === '\n' ? text[i] : ' ';
                i++;
            }
            lastFlush = i;
            continue;
        }
        i++;
    }

    return lastFlush === 0 ? text : out + text.slice(lastFlush);
}

export function parse(text: string, isJson = false): ParsedDocument {
    const source = isJson ? maskJsoncComments(text) : text;
    const doc = parseDocument(source, {
        keepSourceTokens: false,
        prettyErrors: false,
        strict: false,
        uniqueKeys: false,
        logLevel: 'silent',
    });
    return { text, doc, lines: new LineIndex(text), isJson };
}

export function keyOf(pair: Pair<unknown, unknown>): string | undefined {
    const key = pair.key;
    if (isScalar(key)) {
        return key.value === null || key.value === undefined ? undefined : String(key.value);
    }
    return typeof key === 'string' ? key : undefined;
}

/**
 * End of a node's content. The parser lets a block collection run up to the start of the line
 * that follows it; for ranges shown to the user it should end where its last value ends.
 */
function contentEnd(node: Node, depth = 0): number {
    const end = node.range ? node.range[1] : 0;
    if (depth > 64) {
        return end;
    }
    if (isMap(node) && !node.flow && node.items.length > 0) {
        const last = node.items[node.items.length - 1];
        const tail = isPair(last) ? ((last.value ?? last.key) as Node | null) : null;
        return tail && tail.range ? Math.min(end, contentEnd(tail, depth + 1)) : end;
    }
    if (isSeq(node) && !node.flow && node.items.length > 0) {
        const tail = node.items[node.items.length - 1] as Node | null;
        return tail && tail.range ? Math.min(end, contentEnd(tail, depth + 1)) : end;
    }
    return end;
}

export function rangeOf(node: Node | null | undefined): OffsetRange | undefined {
    if (!node || !node.range) {
        return undefined;
    }
    return { start: node.range[0], end: Math.max(node.range[0], contentEnd(node)) };
}

export function findPair(map: unknown, key: string, ignoreCase = false): Pair<unknown, unknown> | undefined {
    if (!isMap(map)) {
        return undefined;
    }
    const wanted = ignoreCase ? key.toLowerCase() : key;
    for (const item of map.items) {
        if (!isPair(item)) {
            continue;
        }
        const name = keyOf(item);
        if (name !== undefined && (ignoreCase ? name.toLowerCase() : name) === wanted) {
            return item;
        }
    }
    return undefined;
}

export function mapKeys(map: unknown): string[] {
    if (!isMap(map)) {
        return [];
    }
    const keys: string[] = [];
    for (const item of map.items) {
        const name = isPair(item) ? keyOf(item) : undefined;
        if (name !== undefined) {
            keys.push(name);
        }
    }
    return keys;
}

/** The node at `path`, `null` for an explicit empty value and `undefined` when the path doesn't exist. */
export function getNode(parsed: ParsedDocument, path: PathSegment[]): Node | null | undefined {
    let current: unknown = parsed.doc.contents;
    for (const segment of path) {
        if (typeof segment === 'number') {
            if (!isSeq(current)) {
                return undefined;
            }
            current = current.items[segment];
        } else {
            const pair = findPair(current, segment);
            if (!pair) {
                return undefined;
            }
            current = pair.value;
        }
        if (current === undefined) {
            return undefined;
        }
    }
    return current as Node | null;
}

/** Plain JavaScript value of a node (`undefined` when it can't be converted). */
export function toValue(parsed: ParsedDocument, node: unknown): unknown {
    if (node === null || node === undefined) {
        return node;
    }
    try {
        return (node as Node).toJS(parsed.doc);
    } catch {
        return undefined;
    }
}

export function scalarString(node: unknown): string | undefined {
    return isScalar(node) && typeof node.value === 'string' ? node.value : undefined;
}

export interface Located {
    /** Path of the node. For a key this is the path of the property it names. */
    path: PathSegment[];
    role: 'key' | 'value';
    node: Node;
    /** The pair the node belongs to, when it is a mapping key or the value of one. */
    pair?: Pair<unknown, unknown>;
}

/** Finds the innermost key or value whose source range contains `offset`. */
export function locate(parsed: ParsedDocument, offset: number): Located | undefined {
    const contains = (node: unknown): node is Node => {
        const range = rangeOf(node as Node);
        return !!range && range.start <= offset && offset <= range.end;
    };

    const descend = (node: unknown, path: PathSegment[], pair?: Pair<unknown, unknown>): Located | undefined => {
        if (!contains(node)) {
            return undefined;
        }
        if (isMap(node)) {
            for (const item of node.items) {
                if (!isPair(item)) {
                    continue;
                }
                const name = keyOf(item);
                if (name === undefined) {
                    continue;
                }
                if (contains(item.key)) {
                    return { path: [...path, name], role: 'key', node: item.key as Node, pair: item };
                }
                const inner = descend(item.value, [...path, name], item);
                if (inner) {
                    return inner;
                }
            }
        } else if (isSeq(node)) {
            for (let index = 0; index < node.items.length; index++) {
                const inner = descend(node.items[index], [...path, index]);
                if (inner) {
                    return inner;
                }
            }
        }
        return { path, role: 'value', node, pair };
    };

    return descend(parsed.doc.contents, []);
}

export type Visitor = (node: Node | null, path: PathSegment[], pair: Pair<unknown, unknown> | undefined) => void;

/** Visits every value node in document order, with its path. */
export function walk(parsed: ParsedDocument, visitor: Visitor): void {
    const visit = (node: unknown, path: PathSegment[], pair: Pair<unknown, unknown> | undefined, depth: number): void => {
        if (depth > 64) {
            return;
        }
        visitor((node ?? null) as Node | null, path, pair);
        if (isMap(node)) {
            for (const item of node.items) {
                const name = isPair(item) ? keyOf(item) : undefined;
                if (name !== undefined) {
                    visit(item.value, [...path, name], item, depth + 1);
                }
            }
        } else if (isSeq(node)) {
            node.items.forEach((item, index) => visit(item, [...path, index], undefined, depth + 1));
        }
    };
    visit(parsed.doc.contents, [], undefined, 0);
}

/** An alias (`*name`) and the node its anchor (`&name`) is on; `undefined` when there is no such anchor. */
export interface AliasLink {
    alias: Alias;
    target: Node | undefined;
}

/** Every alias in the document, also those in keys, in document order. */
export function aliasLinks(parsed: ParsedDocument): AliasLink[] {
    const links: AliasLink[] = [];
    visit(parsed.doc, {
        Alias(_key, alias) {
            links.push({ alias, target: alias.resolve(parsed.doc) });
        },
    });
    return links;
}

/**
 * Maps offsets inside a scalar's *value* to offsets in the document, accounting for quotes,
 * escapes, line folding, and block scalar indentation. Returns undefined if the source cannot be
 * reliably aligned with `scalar.value`; callers fall back to the whole node.
 */
export function valueOffsetMapper(parsed: ParsedDocument, scalar: Scalar): ((valueOffset: number) => number) | undefined {
    const range = rangeOf(scalar);
    if (!range || typeof scalar.value !== 'string') {
        return undefined;
    }
    const raw = parsed.text.slice(range.start, range.end);
    const val = scalar.value;
    const offsets: number[] = [];

    if (scalar.type === Scalar.QUOTE_DOUBLE || (parsed.isJson && raw.startsWith('"'))) {
        if (raw.length < 1 || raw[0] !== '"') {
            return undefined;
        }
        if (raw.length === 1) {
            offsets.push(range.start + 1);
        } else {
            let i = 1;
            const limit = raw.length - 1;
            let lastNonSpace = 0;
            while (i < limit) {
                const ch = raw[i];
                if (ch === '\r' || ch === '\n') {
                    offsets.length = lastNonSpace;
                    let newlines = 0;
                    while (i < limit && (raw[i] === '\r' || raw[i] === '\n' || raw[i] === ' ' || raw[i] === '\t')) {
                        if (raw[i] === '\r') {
                            newlines++;
                            if (raw[i + 1] === '\n') {
                                i++;
                            }
                            i++;
                        } else if (raw[i] === '\n') {
                            newlines++;
                            i++;
                        } else {
                            i++;
                        }
                    }
                    if (newlines === 1) {
                        offsets.push(range.start + i);
                    } else {
                        for (let n = 1; n < newlines; n++) {
                            offsets.push(range.start + i);
                        }
                    }
                    lastNonSpace = offsets.length;
                    continue;
                }
                if (ch === '\\') {
                    const next = raw[i + 1];
                    if (next === '\r' || next === '\n') {
                        i += 2;
                        if (next === '\r' && raw[i] === '\n') {
                            i++;
                        }
                        while (i < limit && (raw[i] === ' ' || raw[i] === '\t')) {
                            i++;
                        }
                        lastNonSpace = offsets.length;
                        continue;
                    }
                    offsets.push(range.start + i);
                    if (next === 'U') {
                        const cp = parseInt(raw.slice(i + 2, i + 10), 16);
                        if (cp > 0xffff) {
                            offsets.push(range.start + i);
                        }
                        i += 10;
                    } else {
                        i += next === 'x' ? 4 : next === 'u' ? 6 : 2;
                    }
                    lastNonSpace = offsets.length;
                    continue;
                }
                offsets.push(range.start + i);
                i++;
                if (ch !== ' ' && ch !== '\t') {
                    lastNonSpace = offsets.length;
                }
            }
            offsets.push(range.start + raw.length - 1);
        }
    } else if (scalar.type === Scalar.QUOTE_SINGLE) {
        if (raw.length < 1 || raw[0] !== "'") {
            return undefined;
        }
        if (raw.length === 1) {
            offsets.push(range.start + 1);
        } else {
            let i = 1;
            const limit = raw.length - 1;
            let lastNonSpace = 0;
            while (i < limit) {
                const ch = raw[i];
                if (ch === '\r' || ch === '\n') {
                    offsets.length = lastNonSpace;
                    let newlines = 0;
                    while (i < limit && (raw[i] === '\r' || raw[i] === '\n' || raw[i] === ' ' || raw[i] === '\t')) {
                        if (raw[i] === '\r') {
                            newlines++;
                            if (raw[i + 1] === '\n') {
                                i++;
                            }
                            i++;
                        } else if (raw[i] === '\n') {
                            newlines++;
                            i++;
                        } else {
                            i++;
                        }
                    }
                    if (newlines === 1) {
                        offsets.push(range.start + i);
                    } else {
                        for (let n = 1; n < newlines; n++) {
                            offsets.push(range.start + i);
                        }
                    }
                    lastNonSpace = offsets.length;
                    continue;
                }
                if (ch === "'" && raw[i + 1] === "'") {
                    offsets.push(range.start + i);
                    i += 2;
                    lastNonSpace = offsets.length;
                    continue;
                }
                offsets.push(range.start + i);
                i++;
                if (ch !== ' ' && ch !== '\t') {
                    lastNonSpace = offsets.length;
                }
            }
            offsets.push(range.start + raw.length - 1);
        }
    } else if (scalar.type === Scalar.PLAIN || scalar.type === undefined) {
        let i = 0;
        let lastNonSpace = 0;
        while (i < raw.length) {
            const ch = raw[i];
            if (ch === '\r' || ch === '\n') {
                offsets.length = lastNonSpace;
                let newlines = 0;
                while (i < raw.length && (raw[i] === '\r' || raw[i] === '\n' || raw[i] === ' ' || raw[i] === '\t')) {
                    if (raw[i] === '\r') {
                        newlines++;
                        if (raw[i + 1] === '\n') {
                            i++;
                        }
                        i++;
                    } else if (raw[i] === '\n') {
                        newlines++;
                        i++;
                    } else {
                        i++;
                    }
                }
                if (newlines === 1) {
                    offsets.push(range.start + i);
                } else {
                    for (let n = 1; n < newlines; n++) {
                        offsets.push(range.start + i);
                    }
                }
                lastNonSpace = offsets.length;
                continue;
            }
            offsets.push(range.start + i);
            i++;
            if (ch !== ' ' && ch !== '\t') {
                lastNonSpace = offsets.length;
            }
        }
        offsets.push(range.start + raw.length);
    } else if (scalar.type === Scalar.BLOCK_LITERAL || scalar.type === Scalar.BLOCK_FOLDED) {
        const firstNl = raw.search(/\r?\n/);
        if (firstNl < 0) {
            return undefined;
        }
        const header = raw.slice(0, firstNl).replace(/#.*$/, '');
        const chomp = header.includes('-') ? 'strip' : header.includes('+') ? 'keep' : 'clip';
        const bodyStart = firstNl + (raw[firstNl] === '\r' && raw[firstNl + 1] === '\n' ? 2 : 1);

        const lines: { start: number; end: number }[] = [];
        let pos = bodyStart;
        while (pos <= raw.length) {
            const rest = raw.slice(pos);
            const match = rest.match(/\r?\n/);
            const lineEnd = match && match.index !== undefined ? pos + match.index : raw.length;
            lines.push({ start: pos, end: lineEnd });
            if (!match) {
                break;
            }
            pos = lineEnd + match[0].length;
        }

        const firstContentIdx = lines.findIndex(line => /[^ ]/.test(raw.slice(line.start, line.end)));
        if (firstContentIdx < 0) {
            return undefined;
        }
        const firstLine = raw.slice(lines[firstContentIdx].start, lines[firstContentIdx].end);
        const rawLead = (firstLine.match(/^ */) ?? [''])[0].length;
        const valMatch = val.match(/^\n*( *)\S/);
        const valLead = valMatch ? valMatch[1].length : 0;
        const indent = rawLead - valLead;
        if (indent < 0) {
            return undefined;
        }

        const isLineEmpty = (li: number): boolean => raw.slice(lines[li].start, lines[li].end).length <= indent;
        let lastNonEmpty = lines.length - 1;
        while (lastNonEmpty >= 0 && isLineEmpty(lastNonEmpty)) {
            lastNonEmpty--;
        }
        const endLine = chomp === 'keep' ? lines.length - 1 : lastNonEmpty;

        if (scalar.type === Scalar.BLOCK_LITERAL) {
            for (let li = 0; li <= endLine; li++) {
                const line = lines[li];
                const lineStr = raw.slice(line.start, line.end);
                const strip = Math.min(indent, (lineStr.match(/^ */) ?? [''])[0].length);
                for (let ci = strip; ci < lineStr.length; ci++) {
                    offsets.push(range.start + line.start + ci);
                }
                if ((li < endLine || chomp !== 'strip') && offsets.length < val.length) {
                    offsets.push(range.start + line.end);
                }
            }
        } else {
            const isMoreIndented = (li: number): boolean => {
                const lineStr = raw.slice(lines[li].start, lines[li].end);
                return lineStr.length > indent && lineStr[indent] === ' ';
            };
            const nextNonEmptyIsMoreIndented = (from: number): boolean => {
                for (let j = from; j <= endLine; j++) {
                    if (!isLineEmpty(j)) {
                        return isMoreIndented(j);
                    }
                }
                return false;
            };
            for (let li = 0; li <= endLine; li++) {
                const line = lines[li];
                const lineStr = raw.slice(line.start, line.end);
                const empty = isLineEmpty(li);
                if (!empty) {
                    const strip = Math.min(indent, (lineStr.match(/^ */) ?? [''])[0].length);
                    for (let ci = strip; ci < lineStr.length; ci++) {
                        offsets.push(range.start + line.start + ci);
                    }
                }
                if (li === endLine) {
                    if (chomp !== 'strip' && offsets.length < val.length) {
                        offsets.push(range.start + line.end);
                    }
                    break;
                }
                const nextEmpty = isLineEmpty(li + 1);
                if (empty || isMoreIndented(li) || isMoreIndented(li + 1) || !nextEmpty || nextNonEmptyIsMoreIndented(li + 1)) {
                    offsets.push(range.start + line.end);
                }
            }
        }
        offsets.push(range.end);
    } else {
        return undefined;
    }

    // One entry per value character plus one for the end; anything else means the scan went wrong.
    if (offsets.length !== val.length + 1) {
        return undefined;
    }
    return (valueOffset: number) => offsets[Math.max(0, Math.min(valueOffset, offsets.length - 1))];
}

export { isAlias, isMap, isPair, isScalar, isSeq };
export type { Node, Pair, Scalar, YAMLMap, YAMLSeq };
