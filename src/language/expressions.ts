// Copyright (c) LibreDsc.
// Licensed under the MIT License.

/**
 * Microsoft DSC configuration expressions: `[function(args).member[0]]`.
 *
 * The grammar follows grammars/tree-sitter-dscexpression in the PowerShell/DSC repository:
 * a string that starts with `[` is an expression, `[[` escapes a literal bracket, arguments are
 * nested expressions, single-quoted strings (with `''` as the escaped quote), integers or booleans.
 */

import { OffsetRange } from '../types';

export function isExpression(value: unknown): boolean {
    return typeof value === 'string' && value.startsWith('[') && !value.startsWith('[[');
}

export interface StringNode extends OffsetRange {
    kind: 'string';
    value: string;
}

export interface LiteralNode extends OffsetRange {
    kind: 'number' | 'boolean';
    text: string;
}

export interface CallNode extends OffsetRange {
    kind: 'call';
    name: string;
    nameRange: OffsetRange;
    args: ExpressionNode[];
}

export type ExpressionNode = CallNode | StringNode | LiteralNode;

export interface ExpressionError extends OffsetRange {
    message: string;
}

export interface ParsedExpression {
    root?: CallNode;
    /** Every function call in the expression, outermost first. */
    calls: CallNode[];
    errors: ExpressionError[];
}

const IDENT_START = /[_a-zA-Z]/;
const IDENT_PART = /[_a-zA-Z0-9]/;

/** Parses an expression string. Offsets in the result are relative to the start of `value`. */
export function parseExpression(value: string): ParsedExpression {
    const calls: CallNode[] = [];
    const errors: ExpressionError[] = [];
    let pos = 0;

    const fail = (message: string, start = pos, end = Math.min(value.length, start + 1)): undefined => {
        // Only the first problem is useful; later ones are usually a consequence of it.
        if (errors.length === 0) {
            errors.push({ message, start, end: Math.max(end, start) });
        }
        return undefined;
    };
    const skipSpace = (): void => {
        while (pos < value.length && /\s/.test(value[pos])) {
            pos++;
        }
    };

    const parseIdentifier = (): { name: string; range: OffsetRange } | undefined => {
        const start = pos;
        if (!IDENT_START.test(value[pos] ?? '')) {
            return undefined;
        }
        while (pos < value.length && IDENT_PART.test(value[pos])) {
            pos++;
        }
        // User-defined functions are called as namespace.name
        if (value[pos] === '.' && /[a-zA-Z0-9]/.test(value[pos + 1] ?? '')) {
            const mark = pos;
            pos++;
            while (pos < value.length && /[a-zA-Z0-9]/.test(value[pos])) {
                pos++;
            }
            let lookahead = pos;
            while (lookahead < value.length && /\s/.test(value[lookahead])) {
                lookahead++;
            }
            if (value[lookahead] !== '(') {
                pos = mark;
            }
        }
        return { name: value.slice(start, pos), range: { start, end: pos } };
    };

    const parseString = (): StringNode | undefined => {
        const start = pos;
        pos++;
        let text = '';
        while (pos < value.length) {
            if (value[pos] === "'") {
                if (value[pos + 1] === "'") {
                    text += "'";
                    pos += 2;
                    continue;
                }
                pos++;
                return { kind: 'string', value: text, start, end: pos };
            }
            text += value[pos];
            pos++;
        }
        return fail('The string is missing its closing single quote.', start, value.length);
    };

    const parseAccessors = (): boolean => {
        for (;;) {
            if (value[pos] === '.') {
                const start = pos;
                pos++;
                const nameStart = pos;
                while (pos < value.length && /[a-zA-Z0-9_-]/.test(value[pos])) {
                    pos++;
                }
                if (pos === nameStart) {
                    fail("Expected a property name after '.'.", start, pos + 1);
                    return false;
                }
            } else if (value[pos] === '[') {
                const start = pos;
                pos++;
                skipSpace();
                let ok: unknown;
                if (value[pos] === "'") {
                    ok = parseString();
                } else if (/[-0-9]/.test(value[pos] ?? '')) {
                    ok = parseNumber();
                } else {
                    ok = parseCall();
                }
                if (!ok) {
                    fail('Expected an index: a number, a quoted property name or an expression.', start, pos + 1);
                    return false;
                }
                skipSpace();
                if (value[pos] !== ']') {
                    fail("The index is missing its closing ']'.", start, pos + 1);
                    return false;
                }
                pos++;
            } else {
                return true;
            }
        }
    };

    const parseNumber = (): LiteralNode | undefined => {
        const start = pos;
        if (value[pos] === '-') {
            pos++;
        }
        const digits = pos;
        while (pos < value.length && /[0-9]/.test(value[pos])) {
            pos++;
        }
        if (pos === digits) {
            return fail('Expected a number.', start, pos + 1);
        }
        return { kind: 'number', text: value.slice(start, pos), start, end: pos };
    };

    const parseArgument = (): ExpressionNode | undefined => {
        skipSpace();
        const ch = value[pos];
        if (ch === "'") {
            return parseString();
        }
        if (ch !== undefined && /[-0-9]/.test(ch)) {
            return parseNumber();
        }
        if (ch !== undefined && IDENT_START.test(ch)) {
            const start = pos;
            const word = value.slice(pos).match(/^(true|false)\b/);
            if (word) {
                let lookahead = pos + word[1].length;
                while (lookahead < value.length && /\s/.test(value[lookahead])) {
                    lookahead++;
                }
                if (value[lookahead] !== '(') {
                    pos += word[1].length;
                    return { kind: 'boolean', text: word[1], start, end: pos };
                }
            }
            return parseCall();
        }
        return fail('Expected an argument: a function call, a quoted string, a number or a boolean.');
    };

    function parseCall(): CallNode | undefined {
        skipSpace();
        const start = pos;
        const identifier = parseIdentifier();
        if (!identifier) {
            return fail('Expected a function name.');
        }
        skipSpace();
        if (value[pos] !== '(') {
            return fail(`Expected '(' after '${identifier.name}'.`, identifier.range.start, identifier.range.end);
        }
        pos++;
        const call: CallNode = { kind: 'call', name: identifier.name, nameRange: identifier.range, args: [], start, end: pos };
        calls.push(call);

        skipSpace();
        if (value[pos] === ')') {
            pos++;
        } else {
            for (;;) {
                const argument = parseArgument();
                if (!argument) {
                    return undefined;
                }
                call.args.push(argument);
                skipSpace();
                if (value[pos] === ',') {
                    pos++;
                    continue;
                }
                if (value[pos] === ')') {
                    pos++;
                    break;
                }
                return fail(`Expected ',' or ')' in the arguments of '${identifier.name}'.`);
            }
        }
        if (!parseAccessors()) {
            return undefined;
        }
        call.end = pos;
        return call;
    }

    if (value[0] !== '[') {
        return { calls, errors };
    }
    pos = 1;
    const root = parseCall();
    if (root) {
        skipSpace();
        if (pos >= value.length) {
            fail("The expression is missing its closing ']'.", value.length - 1, value.length);
        } else if (value[pos] !== ']') {
            fail(`Unexpected '${value[pos]}' where the expression should end with ']'.`, pos, pos + 1);
        } else {
            pos++;
            skipSpace();
            if (pos < value.length) {
                fail("Unexpected text after the closing ']' of the expression.", pos, value.length);
            }
        }
    }
    // Calls are pushed when their '(' is seen, so the outermost call comes first already.
    return { root, calls, errors };
}

export interface ExpressionToken {
    call: CallNode;
    /** Set when the offset is on the function name. */
    onName: boolean;
    /** Set when the offset is inside one of the call's direct arguments. */
    argument?: ExpressionNode;
    argIndex?: number;
}

/** The function name or direct argument under `offset` (relative to the expression string). */
export function tokenAt(expression: ParsedExpression, offset: number): ExpressionToken | undefined {
    // Inner calls come later in the list, so the last match is the most specific one.
    let found: ExpressionToken | undefined;
    for (const call of expression.calls) {
        if (call.nameRange.start <= offset && offset <= call.nameRange.end) {
            found = { call, onName: true };
        }
        call.args.forEach((argument, argIndex) => {
            if (argument.kind !== 'call' && argument.start <= offset && offset <= argument.end) {
                found = { call, onName: false, argument, argIndex };
            }
        });
    }
    return found;
}

export interface CallFrame {
    name: string;
    argIndex: number;
    /** Literal string arguments completed so far, by position. */
    stringArgs: (string | undefined)[];
}

export interface ExpressionCursor {
    /**
     * `function`: a function name can be typed here. `string`: inside a quoted string argument.
     * `none`: inside the expression, but nothing can be completed at this spot.
     */
    kind: 'function' | 'string' | 'none';
    /** The text typed so far for the item under the cursor. */
    partial: string;
    /** Offset in the prefix where `partial` starts. */
    partialStart: number;
    /** Enclosing calls, outermost first. */
    callStack: CallFrame[];
}

/**
 * Analyses the part of an expression that precedes the cursor. Unlike {@link parseExpression}
 * this tolerates incomplete input, which is the normal state while typing.
 */
export function analyzeExpressionPrefix(prefix: string): ExpressionCursor {
    const callStack: CallFrame[] = [];
    let i = 1;
    let lastSignificant = '[';

    while (i < prefix.length) {
        const ch = prefix[i];
        if (ch === "'") {
            const start = i + 1;
            let text = '';
            let closed = false;
            i++;
            while (i < prefix.length) {
                if (prefix[i] === "'") {
                    if (prefix[i + 1] === "'") {
                        text += "'";
                        i += 2;
                        continue;
                    }
                    closed = true;
                    i++;
                    break;
                }
                text += prefix[i];
                i++;
            }
            if (!closed) {
                return { kind: 'string', partial: text, partialStart: start, callStack };
            }
            const top = callStack[callStack.length - 1];
            if (top) {
                top.stringArgs[top.argIndex] = text;
            }
            lastSignificant = "'";
        } else if (IDENT_START.test(ch)) {
            const start = i;
            while (i < prefix.length && /[_a-zA-Z0-9.]/.test(prefix[i])) {
                i++;
            }
            const name = prefix.slice(start, i);
            if (i >= prefix.length) {
                const afterAccessor = lastSignificant === ')' || lastSignificant === ']' || lastSignificant === '.';
                return { kind: afterAccessor ? 'none' : 'function', partial: name, partialStart: start, callStack };
            }
            let lookahead = i;
            while (lookahead < prefix.length && /\s/.test(prefix[lookahead])) {
                lookahead++;
            }
            if (prefix[lookahead] === '(') {
                callStack.push({ name, argIndex: 0, stringArgs: [] });
                i = lookahead + 1;
                lastSignificant = '(';
            } else {
                lastSignificant = 'a';
            }
        } else if (ch === ',') {
            const top = callStack[callStack.length - 1];
            if (top) {
                top.argIndex++;
            }
            lastSignificant = ',';
            i++;
        } else if (ch === ')') {
            callStack.pop();
            lastSignificant = ')';
            i++;
        } else if (/\s/.test(ch)) {
            i++;
        } else {
            lastSignificant = ch;
            i++;
        }
    }

    const canStartFunction = lastSignificant === '[' || lastSignificant === '(' || lastSignificant === ',';
    return { kind: canStartFunction ? 'function' : 'none', partial: '', partialStart: prefix.length, callStack };
}

/** Splits a function syntax string such as `concat( <a>, <b>, ... )` into its parameter labels. */
export function syntaxParameters(syntax: string): { label: string; range: OffsetRange }[] {
    const open = syntax.indexOf('(');
    const close = syntax.lastIndexOf(')');
    if (open < 0 || close <= open) {
        return [];
    }
    const result: { label: string; range: OffsetRange }[] = [];
    let depth = 0;
    let start = open + 1;
    const push = (end: number): void => {
        const raw = syntax.slice(start, end);
        const label = raw.trim();
        if (label) {
            const offset = start + raw.indexOf(label);
            result.push({ label, range: { start: offset, end: offset + label.length } });
        }
    };
    for (let i = open + 1; i < close; i++) {
        const ch = syntax[i];
        if (ch === '(' || ch === '[' || ch === '<') {
            depth++;
        } else if (ch === ')' || ch === ']' || ch === '>') {
            depth--;
        } else if (ch === ',' && depth === 0) {
            push(i);
            start = i + 1;
        }
    }
    push(close);
    return result;
}
