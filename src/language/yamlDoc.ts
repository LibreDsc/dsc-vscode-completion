// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import { Document, Node, Pair, Scalar, YAMLMap, YAMLSeq, isMap, isPair, isScalar, isSeq, parseDocument } from 'yaml';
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

export function parse(text: string, isJson = false): ParsedDocument {
    const doc = parseDocument(text, {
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

/**
 * Maps offsets inside a scalar's *value* to offsets in the document, accounting for quotes and
 * escapes. Returns undefined for scalars that span lines (folded and block scalars), where a
 * precise mapping isn't worth the complexity; callers fall back to the whole node.
 */
export function valueOffsetMapper(parsed: ParsedDocument, scalar: Scalar): ((valueOffset: number) => number) | undefined {
    const range = rangeOf(scalar);
    if (!range || typeof scalar.value !== 'string') {
        return undefined;
    }
    const raw = parsed.text.slice(range.start, range.end);
    if (/[\r\n]/.test(raw)) {
        return undefined;
    }

    const offsets: number[] = [];
    if (scalar.type === Scalar.QUOTE_DOUBLE || (parsed.isJson && raw.startsWith('"'))) {
        for (let i = 1; i < raw.length - 1; i++) {
            offsets.push(range.start + i);
            if (raw[i] === '\\') {
                const next = raw[i + 1];
                i += next === 'x' ? 3 : next === 'u' ? 5 : next === 'U' ? 9 : 1;
            }
        }
        offsets.push(range.start + raw.length - 1);
    } else if (scalar.type === Scalar.QUOTE_SINGLE) {
        for (let i = 1; i < raw.length - 1; i++) {
            offsets.push(range.start + i);
            if (raw[i] === "'" && raw[i + 1] === "'") {
                i++;
            }
        }
        offsets.push(range.start + raw.length - 1);
    } else if (scalar.type === Scalar.PLAIN || scalar.type === undefined) {
        for (let i = 0; i <= raw.length; i++) {
            offsets.push(range.start + i);
        }
    } else {
        return undefined;
    }

    // One entry per value character plus one for the end; anything else means the scan went wrong.
    if (offsets.length !== scalar.value.length + 1) {
        return undefined;
    }
    return (valueOffset: number) => offsets[Math.max(0, Math.min(valueOffset, offsets.length - 1))];
}

export { isMap, isPair, isScalar, isSeq };
export type { Node, Pair, Scalar, YAMLMap, YAMLSeq };
