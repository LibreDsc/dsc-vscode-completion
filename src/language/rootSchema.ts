// Copyright (c) LibreDsc.
// Licensed under the MIT License.

/**
 * Finds the `$schema` of a document without parsing it: the start of a document is all there is to
 * go by, and that is rarely valid YAML or JSON by itself. Only a property of the document's own
 * counts. A comment, a block of text or a nested object can hold a `$schema` too, and that says
 * nothing about the file it is in.
 */

const KEY = '$schema';

/** The text between quotes that start at `start`, and where it ends. Undefined when it isn't closed. */
function readQuoted(text: string, start: number): { value: string; end: number } | undefined {
    const quote = text[start];
    let value = '';
    for (let index = start + 1; index < text.length; index++) {
        const char = text[index];
        if (quote === '"' && char === '\\') {
            // Only what an address or a property name can hold matters: `\/` is `/`, `\"` is `"`.
            value += text[++index] ?? '';
        } else if (char === quote) {
            if (quote === "'" && text[index + 1] === "'") {
                value += "'";
                index++;
            } else {
                return { value, end: index + 1 };
            }
        } else {
            value += char;
        }
    }
    return undefined;
}

/** The first position from `index` that is neither white space nor part of a comment. */
function skipBlank(text: string, index: number): number {
    while (index < text.length) {
        if (/\s/.test(text[index])) {
            index++;
        } else if (text[index] === '#' || text.startsWith('//', index)) {
            const end = text.indexOf('\n', index);
            index = end < 0 ? text.length : end + 1;
        } else if (text.startsWith('/*', index)) {
            const end = text.indexOf('*/', index + 2);
            index = end < 0 ? text.length : end + 2;
        } else {
            break;
        }
    }
    return index;
}

/** Whether the character at `index` ends a name or a value that isn't quoted. */
function endsFlowScalar(text: string, index: number): boolean {
    return index >= text.length || /[\s,{}[\]]/.test(text[index]);
}

/** A name or a value in a flow mapping: quoted, or everything up to what ends it. */
function readFlowScalar(text: string, start: number): { value: string; end: number } | undefined {
    if (text[start] === '"' || text[start] === "'") {
        return readQuoted(text, start);
    }
    let end = start;
    // A colon only ends a name when something other than text follows: `https://…` is one value.
    while (!endsFlowScalar(text, end) && !(text[end] === ':' && endsFlowScalar(text, end + 1))) {
        end++;
    }
    return end > start ? { value: text.slice(start, end), end } : undefined;
}

/** `$schema` of a document written as `{ … }`, which is JSON, or YAML in its flow style. */
function flowSchema(text: string, start: number): string | undefined {
    let depth = 0;
    let index = start;
    while ((index = skipBlank(text, index)) < text.length) {
        const char = text[index];
        if (char === '{' || char === '[') {
            depth++;
            index++;
        } else if (char === '}' || char === ']') {
            if (--depth <= 0) {
                return undefined;
            }
            index++;
        } else if (char === ',' || char === ':') {
            index++;
        } else {
            const scalar = readFlowScalar(text, index);
            if (!scalar) {
                return undefined;
            }
            index = scalar.end;
            if (depth === 1 && scalar.value === KEY) {
                const colon = skipBlank(text, index);
                if (text[colon] === ':') {
                    return readFlowScalar(text, skipBlank(text, colon + 1))?.value;
                }
            }
        }
    }
    return undefined;
}

/** The value a line of YAML ends with, after `key:`. Undefined when there is only a comment, or nothing. */
function blockScalar(rest: string): string | undefined {
    const text = rest.trim();
    if (text === '' || text.startsWith('#')) {
        return undefined;
    }
    return text[0] === '"' || text[0] === "'" ? readQuoted(text, 0)?.value : text.split(/\s/)[0];
}

/** `$schema` of a document written in the block style of YAML, one property on a line. */
function blockSchema(lines: string[]): string | undefined {
    let indent: number | undefined;
    for (let index = 0; index < lines.length; index++) {
        const line = lines[index];
        const content = line.trimStart();
        if (content === '' || content.startsWith('#')) {
            continue;
        }
        if (/^(---|\.\.\.)(\s|$)/.test(line)) {
            if (indent !== undefined) {
                // The next document in the same file.
                return undefined;
            }
            continue;
        }
        if (indent === undefined) {
            if (line.startsWith('%')) {
                continue;
            }
            indent = line.length - content.length;
        }
        // The properties of the document are all as far in as the first one; what is in a property,
        // a block of text included, is further in.
        if (line.length - content.length !== indent) {
            continue;
        }
        const property = /^(?:\$schema|"\$schema"|'\$schema')\s*:(\s.*)?$/.exec(content);
        if (property) {
            return blockScalar(property[1] ?? '')
                // The value can be on the line below.
                ?? blockScalar(lines.slice(index + 1).find(next => next.trim() !== '' && !next.trimStart().startsWith('#')) ?? '');
        }
    }
    return undefined;
}

/** The `$schema` property of a document, from the text it starts with. */
export function rootSchema(text: string): string | undefined {
    const source = text.replace(/^\uFEFF/, '');
    const lines = source.split(/\r?\n/);
    // What comes before a document in YAML: comments, directives and the line that starts it.
    let start = 0;
    for (const line of lines) {
        if (!/^\s*(#.*)?$|^%|^---\s*(#.*)?$/.test(line)) {
            break;
        }
        start += line.length + (source[start + line.length] === '\r' ? 2 : 1);
    }
    const first = skipBlank(source, start);
    return source[first] === '{' ? flowSchema(source, first) : blockSchema(lines);
}
