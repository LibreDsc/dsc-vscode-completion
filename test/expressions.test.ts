// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import * as assert from 'assert';
import { describe, it } from 'mocha';
import {
    analyzeExpressionPrefix,
    collectDocumentExpressions,
    fromServerAst,
    isExpression,
    parseExpression,
    syntaxParameters,
    tokenAt,
    tokenizeExpression,
} from '../src/language/expressions';
import { parse } from '../src/language/yamlDoc';
import { ExpressionParseResult } from '../src/types';

describe('Expressions', () => {
    describe('isExpression', () => {
        it('recognises strings that start with a single bracket', () => {
            assert.strictEqual(isExpression("[concat('a', 'b')]"), true);
            assert.strictEqual(isExpression('[[literal]'), false);
            assert.strictEqual(isExpression('plain'), false);
            assert.strictEqual(isExpression(5), false);
        });
    });

    describe('parseExpression', () => {
        it('parses a function call with string arguments', () => {
            const parsed = parseExpression("[concat('a', 'b')]");
            assert.deepStrictEqual(parsed.errors, []);
            assert.strictEqual(parsed.root?.name, 'concat');
            assert.strictEqual(parsed.root?.args.length, 2);
            assert.deepStrictEqual(parsed.root?.nameRange, { start: 1, end: 7 });
        });

        it('parses nested calls, member access and indexes', () => {
            const value = "[reference(resourceId('Microsoft/OSInfo', 'os')).actualState.items[0]['key']]";
            const parsed = parseExpression(value);
            assert.deepStrictEqual(parsed.errors, []);
            assert.deepStrictEqual(parsed.calls.map(call => call.name), ['reference', 'resourceId']);
            const accessors = parsed.root?.accessors ?? [];
            assert.deepStrictEqual(accessors.map(accessor => accessor.name ?? accessor.index), ['actualState', 'items', 0, 'key']);
            assert.deepStrictEqual(accessors.map(accessor => accessor.nameRange && value.slice(accessor.nameRange.start, accessor.nameRange.end)), ['actualState', 'items', undefined, 'key']);
            assert.deepStrictEqual(parsed.calls[1].accessors, []);
        });

        it('unescapes doubled quotes in strings', () => {
            const parsed = parseExpression("[concat('it''s', 'x')]");
            const first = parsed.root?.args[0];
            assert.strictEqual(first?.kind === 'string' ? first.value : undefined, "it's");
        });

        it('parses numbers, booleans and zero-argument calls', () => {
            const parsed = parseExpression('[if(true, 1, -2)]');
            assert.deepStrictEqual(parsed.errors, []);
            assert.deepStrictEqual(parsed.root?.args.map(arg => arg.kind), ['boolean', 'number', 'number']);
            assert.deepStrictEqual(parseExpression('[true()]').errors, []);
            assert.deepStrictEqual(parseExpression('[ utcNow ( ) ]').errors, []);
        });

        it('parses calls to user-defined functions', () => {
            const parsed = parseExpression("[Contoso.greet('you')]");
            assert.deepStrictEqual(parsed.errors, []);
            assert.strictEqual(parsed.root?.name, 'Contoso.greet');
        });

        it('reports a missing closing bracket', () => {
            const parsed = parseExpression("[concat('a', 'b')");
            assert.strictEqual(parsed.errors.length, 1);
            assert.match(parsed.errors[0].message, /closing '\]'/);
        });

        it('reports an unbalanced parenthesis where it is', () => {
            const value = "[reference(resourceId('A/B', 'c')).contents)]";
            const parsed = parseExpression(value);
            assert.strictEqual(parsed.errors.length, 1);
            assert.match(parsed.errors[0].message, /Unexpected '\)'/);
            assert.strictEqual(parsed.errors[0].start, value.lastIndexOf(')'));
        });

        it('reports a missing closing parenthesis', () => {
            const parsed = parseExpression("[concat('a', 'b']");
            assert.strictEqual(parsed.errors.length, 1);
            assert.match(parsed.errors[0].message, /',' or '\)'/);
        });

        it('reports text that is not a function call', () => {
            assert.strictEqual(parseExpression('[draft] title').errors.length, 1);
            assert.strictEqual(parseExpression("[concat('a', 'b')] trailing").errors.length, 1);
            assert.strictEqual(parseExpression("[concat('a', 'b)]").errors.length, 1);
        });

        it('rejects expressions exceeding maximum nesting depth without throwing', () => {
            const deep = '[' + 'f('.repeat(200) + '1' + ')'.repeat(200) + ']';
            const parsed = parseExpression(deep);
            assert.strictEqual(parsed.errors.length, 1);
            assert.match(parsed.errors[0].message, /maximum nesting depth/);
        });
    });

    describe('tokenAt', () => {
        it('finds function names and string arguments', () => {
            const value = "[concat(parameters('prefix'), 'x')]";
            const parsed = parseExpression(value);
            const onName = tokenAt(parsed, value.indexOf('parameters') + 2);
            assert.strictEqual(onName?.onName, true);
            assert.strictEqual(onName?.call.name, 'parameters');
            const onArgument = tokenAt(parsed, value.indexOf('prefix') + 1);
            assert.strictEqual(onArgument?.call.name, 'parameters');
            assert.strictEqual(onArgument?.argIndex, 0);
        });
    });

    describe('analyzeExpressionPrefix', () => {
        it('offers functions right after the opening bracket', () => {
            const result = analyzeExpressionPrefix('[');
            assert.strictEqual(result.kind, 'function');
            assert.strictEqual(result.partial, '');
        });

        it('tracks the function name being typed', () => {
            const result = analyzeExpressionPrefix('[con');
            assert.strictEqual(result.kind, 'function');
            assert.strictEqual(result.partial, 'con');
            assert.strictEqual(result.partialStart, 1);
        });

        it('tracks the call stack and argument index', () => {
            const result = analyzeExpressionPrefix("[concat('a', ");
            assert.strictEqual(result.kind, 'function');
            assert.deepStrictEqual(result.callStack.map(frame => [frame.name, frame.argIndex]), [['concat', 1]]);
        });

        it('knows when the cursor is inside a string argument', () => {
            const result = analyzeExpressionPrefix("[concat(parameters('na");
            assert.strictEqual(result.kind, 'string');
            assert.strictEqual(result.partial, 'na');
            assert.strictEqual(result.callStack[result.callStack.length - 1].name, 'parameters');
        });

        it('remembers earlier string arguments of the same call', () => {
            const result = analyzeExpressionPrefix("[resourceId('Microsoft/OSInfo', 'o");
            assert.strictEqual(result.kind, 'string');
            const frame = result.callStack[0];
            assert.strictEqual(frame.argIndex, 1);
            assert.strictEqual(frame.stringArgs[0], 'Microsoft/OSInfo');
        });

        it('offers nothing after a complete argument', () => {
            assert.strictEqual(analyzeExpressionPrefix("[concat('a'").kind, 'none');
        });

        it('knows which call a property is read from, and through which accessors', () => {
            const result = analyzeExpressionPrefix("[concat('a', reference(resourceId('A/B', 'c')).rules[0].na");
            assert.strictEqual(result.kind, 'member');
            assert.strictEqual(result.partial, 'na');
            assert.deepStrictEqual(result.memberPath, ['rules', 0]);
            assert.strictEqual(result.target?.name, 'reference');
            assert.deepStrictEqual(result.target?.callArgs[0]?.stringArgs, ['A/B', 'c']);
            assert.deepStrictEqual(result.callStack.map(frame => frame.name), ['concat']);
            assert.strictEqual(analyzeExpressionPrefix("[reference('x').").kind, 'member');
            // What an index that is an expression selects is only known when dsc runs.
            assert.strictEqual(analyzeExpressionPrefix("[reference('x')[copyIndex()].na").kind, 'none');
        });

        it('pops calls that are closed', () => {
            const result = analyzeExpressionPrefix("[concat(toLower('A'), ");
            assert.deepStrictEqual(result.callStack.map(frame => [frame.name, frame.argIndex]), [['concat', 1]]);
        });
    });

    describe('syntaxParameters', () => {
        it('splits a syntax string into parameters', () => {
            const syntax = 'if( <condition>, <value_if_true>, <value_if_false> )';
            const parameters = syntaxParameters(syntax);
            assert.deepStrictEqual(parameters.map(parameter => parameter.label), ['<condition>', '<value_if_true>', '<value_if_false>']);
            assert.strictEqual(syntax.slice(parameters[1].range.start, parameters[1].range.end), '<value_if_true>');
        });

        it('keeps unions and optional parameters together', () => {
            assert.deepStrictEqual(
                syntaxParameters('concat( <string | array>, <string | array>, ... )').map(parameter => parameter.label),
                ['<string | array>', '<string | array>', '...'],
            );
            assert.deepStrictEqual(syntaxParameters('utcNow( [format] )').map(parameter => parameter.label), ['[format]']);
            assert.deepStrictEqual(syntaxParameters('true()'), []);
        });
    });

    describe('tokenizeExpression', () => {
        const tokens = (expr: string) => tokenizeExpression(expr).map(t => ({
            kind: t.kind,
            text: expr.slice(t.start, t.end),
            callName: t.callName,
            argIndex: t.argIndex,
            outer: t.outer,
        }));

        it('returns nothing for non-expressions', () => {
            assert.deepStrictEqual(tokenizeExpression('[[escaped]'), []);
            assert.deepStrictEqual(tokenizeExpression('plain'), []);
        });

        it('tokenizes calls, accessors, indexers, numbers and booleans', () => {
            const expr = "[reference(resourceId('A/B', 'c')).items[0]['k'].flag]";
            assert.deepStrictEqual(tokens(expr).map(t => [t.kind, t.text]), [
                ['bracket', '['],
                ['function', 'reference'],
                ['paren', '('],
                ['function', 'resourceId'],
                ['paren', '('],
                ['string', "'A/B'"],
                ['comma', ','],
                ['string', "'c'"],
                ['paren', ')'],
                ['paren', ')'],
                ['dot', '.'],
                ['property', 'items'],
                ['bracket', '['],
                ['number', '0'],
                ['bracket', ']'],
                ['bracket', '['],
                ['string', "'k'"],
                ['bracket', ']'],
                ['dot', '.'],
                ['property', 'flag'],
                ['bracket', ']'],
            ]);
        });

        it('splits user-defined function namespaces and ignores trailing text after closing bracket', () => {
            const expr = "[Contoso.greet('you', true, -2)] trailing";
            assert.deepStrictEqual(tokens(expr).map(t => [t.kind, t.text]), [
                ['bracket', '['],
                ['namespace', 'Contoso'],
                ['dot', '.'],
                ['function', 'greet'],
                ['paren', '('],
                ['string', "'you'"],
                ['comma', ','],
                ['boolean', 'true'],
                ['comma', ','],
                ['number', '-2'],
                ['paren', ')'],
                ['bracket', ']'],
            ]);
        });

        it('only attaches callName to direct call string arguments, not indexers', () => {
            const expr = "[parameters(variables('a')['b'])]";
            const stringTokens = tokens(expr).filter(t => t.kind === 'string');
            assert.deepStrictEqual(stringTokens, [
                { kind: 'string', text: "'a'", callName: 'variables', argIndex: 0, outer: undefined },
                { kind: 'string', text: "'b'", callName: undefined, argIndex: undefined, outer: undefined },
            ]);
        });

        it('tokenizes incomplete expressions while typing', () => {
            const expr = "[concat(parameters('pre";
            assert.deepStrictEqual(tokens(expr).map(t => [t.kind, t.text, t.callName, t.argIndex]), [
                ['bracket', '[', undefined, undefined],
                ['function', 'concat', 'concat', undefined],
                ['paren', '(', undefined, undefined],
                ['function', 'parameters', 'parameters', undefined],
                ['paren', '(', undefined, undefined],
                ['string', "'pre", 'parameters', 0],
            ]);
        });
    });

    describe('fromServerAst', () => {
        it('converts namespaced calls, nested accessors, literals, and errors', () => {
            const serverResult: ExpressionParseResult = {
                isExpression: true,
                valid: false,
                ast: {
                    kind: 'memberAccess',
                    member: 'actualState',
                    memberSpan: { start: 42, end: 53 },
                    start: 1,
                    end: 53,
                    target: {
                        kind: 'call',
                        namespace: 'Contoso',
                        name: 'greet',
                        nameSpan: { start: 9, end: 14 },
                        start: 1,
                        end: 41,
                        args: [
                            {
                                kind: 'indexAccess',
                                start: 15,
                                end: 33,
                                target: {
                                    kind: 'call',
                                    namespace: null,
                                    name: 'variables',
                                    nameSpan: { start: 15, end: 24 },
                                    start: 15,
                                    end: 30,
                                    args: [{ kind: 'string', value: 'arr', start: 25, end: 29 }],
                                },
                                index: { kind: 'number', value: 0, start: 31, end: 32 },
                            },
                            { kind: 'boolean', value: true, start: 35, end: 39 },
                        ],
                    },
                },
                errors: [{ message: 'Test error', code: 'syntax_error', start: 53, end: 54 }],
            };

            const converted = fromServerAst(serverResult);
            assert.strictEqual(converted.root?.name, 'Contoso.greet');
            assert.deepStrictEqual(converted.root?.nameRange, { start: 1, end: 14 });
            assert.strictEqual(converted.root?.args.length, 2);
            assert.deepStrictEqual(converted.calls.map(call => call.name), ['Contoso.greet', 'variables']);
            assert.deepStrictEqual(converted.root?.accessors.map(accessor => [accessor.name, accessor.nameRange]), [['actualState', { start: 42, end: 53 }]]);
            assert.deepStrictEqual(converted.calls[1].accessors.map(accessor => accessor.index), [0]);
            assert.deepStrictEqual(converted.errors, [{ message: 'Test error', start: 53, end: 54 }]);
        });

        it('ignores malformed server AST nodes without throwing', () => {
            const malformed = {
                isExpression: true,
                valid: false,
                ast: { kind: 'call', name: 'bad', nameSpan: null, args: null, start: 1, end: 5 },
                errors: [null, { message: 123, start: -1, end: 2 }],
            } as unknown as ExpressionParseResult;
            const converted = fromServerAst(malformed);
            assert.strictEqual(converted.root, undefined);
            assert.deepStrictEqual(converted.calls, []);
            assert.deepStrictEqual(converted.errors, []);
        });
    });

    describe('collectDocumentExpressions', () => {
        it('collects unique expression strings from expression sections only', () => {
            const parsed = parse(`
metadata:
  note: "[concat('ignored', 'a')]"
variables:
  v: "[concat('a', 'b')]"
resources:
  - name: one
    type: Test/Res
    properties:
      a: "[concat('a', 'b')]"
      b: "[[escaped]"
      c: "[parameters('p')]"
`);
            assert.deepStrictEqual(collectDocumentExpressions(parsed), [
                "[concat('a', 'b')]",
                "[parameters('p')]",
            ]);
        });
    });
});
