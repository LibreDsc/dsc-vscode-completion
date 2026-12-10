// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import * as assert from 'assert';
import { describe, it } from 'mocha';
import { getHover, getSignatureHelp } from '../src/language/hover';
import { parse } from '../src/language/yamlDoc';
import { ExpressionParseResult } from '../src/types';
import { SCHEMA_LINE, cursor, knowledge } from './helpers';

function hover(marked: string, isJson = false, parsedExpressions?: ReadonlyMap<string, ExpressionParseResult>) {
    const { text, offset } = cursor(marked);
    const result = getHover(parse(text, isJson), offset, knowledge(), parsedExpressions);
    return { text, result, target: result ? text.slice(result.range.start, result.range.end) : undefined };
}

const DOC = `${SCHEMA_LINE}
parameters:
  prefix:
    type: string
    description: Prefix for names
    defaultValue: dev
variables:
  region: west
resources:
  - name: reg
    type: Microsoft.Windows/Registry
    properties:
      keyPath: HKCU\\Software
      valueName: "[concat(parameters('prefix'), variables('region'))]"
  - name: svc
    type: Microsoft.Windows/Service
    dependsOn:
      - "[resourceId('Microsoft.Windows/Registry', 'reg')]"
    properties:
      name: Spooler
      startType: Manual
`;

function at(needle: string, shift = 1): string {
    const index = DOC.indexOf(needle);
    assert.ok(index >= 0, `'${needle}' is not in the document`);
    return DOC.slice(0, index + shift) + '|' + DOC.slice(index + shift);
}

describe('Hover', () => {
    it('describes resource properties', () => {
        const { result, target } = hover(at('keyPath'));
        assert.strictEqual(target, 'keyPath');
        assert.ok(result?.contents.includes('**keyPath** — `string` *(required)*'));
        assert.ok(result?.contents.includes('The path to the registry key.'));
    });

    it('lists the allowed values of enum properties', () => {
        const { result } = hover(at('startType'));
        assert.ok(result?.contents.includes('`"Automatic"`, `"Manual"`, `"Disabled"`'));
    });

    it('describes document and instance keys', () => {
        assert.ok(hover(at('dependsOn')).result?.contents.includes('must process before this one'));
        assert.ok(hover(at('variables:')).result?.contents.includes('Reusable values'));
    });

    it('describes the resource type of an instance', () => {
        const { result, target } = hover(at('Microsoft.Windows/Registry', 5));
        assert.strictEqual(target, 'Microsoft.Windows/Registry');
        assert.ok(result?.contents.includes('Manage Windows Registry keys and values'));
        assert.ok(result?.contents.includes('Capabilities: get, set, delete'));
    });

    it('describes functions in expressions', () => {
        const { result, target } = hover(at('concat(', 2));
        assert.strictEqual(target, 'concat');
        assert.ok(result?.contents.includes('concat( <string | array>'));
    });

    it('describes parameters and variables referenced in expressions', () => {
        const parameter = hover(at("'prefix')", 3));
        assert.strictEqual(parameter.target, "'prefix'");
        assert.ok(parameter.result?.contents.includes('Prefix for names'));
        assert.ok(parameter.result?.contents.includes('Default: `"dev"`'));
        const variable = hover(at("'region')", 3));
        assert.ok(variable.result?.contents.includes('"west"'));
    });

    it('describes the instance a resourceId points at', () => {
        const { result } = hover(at("'reg')]", 2));
        assert.ok(result?.contents.includes('Resource instance **reg**'));
    });

    it('describes a property read from a reference()', () => {
        const text = `${DOC}      status: "[reference(resourceId('Microsoft.Windows/Registry', 'reg')).key|Path]"\n`;
        const { result, target } = hover(text);
        assert.strictEqual(target, 'keyPath');
        assert.ok(result?.contents.includes('The path to the registry key.'));
        assert.ok(result?.contents.includes('Property of Microsoft.Windows/Registry'));
    });

    it('stays quiet where there is nothing to say', () => {
        assert.strictEqual(hover(at('Spooler')).result, undefined);
        assert.strictEqual(hover(at('prefix:')).result, undefined);
    });

    it('works in JSON documents', () => {
        const { result } = hover('{ "resources": [ { "name": "r", "type": "Microsoft.Windows/Registry", "properties": { "key|Path": "x" } } ] }', true);
        assert.ok(result?.contents.includes('The path to the registry key.'));
    });

    it('uses server-parsed AST for expression hover when provided', () => {
        const expr = "[concat(parameters('prefix'), variables('region'))]";
        const serverMap = new Map<string, ExpressionParseResult>([
            [
                expr,
                {
                    isExpression: true,
                    valid: true,
                    ast: {
                        kind: 'call',
                        namespace: null,
                        name: 'concat',
                        nameSpan: { start: 1, end: 7 },
                        start: 1,
                        end: 50,
                        args: [
                            {
                                kind: 'call',
                                namespace: null,
                                name: 'parameters',
                                nameSpan: { start: 8, end: 18 },
                                start: 8,
                                end: 28,
                                args: [{ kind: 'string', value: 'prefix', start: 19, end: 27 }],
                            },
                            {
                                kind: 'call',
                                namespace: null,
                                name: 'variables',
                                nameSpan: { start: 30, end: 39 },
                                start: 30,
                                end: 49,
                                args: [{ kind: 'string', value: 'region', start: 40, end: 48 }],
                            },
                        ],
                    },
                    errors: [],
                },
            ],
        ]);
        const { result, target } = hover(at("'prefix')", 3), false, serverMap);
        assert.strictEqual(target, "'prefix'");
        assert.ok(result?.contents.includes('Prefix for names'));
    });
});

describe('Signature help', () => {
    function signature(marked: string) {
        const { text, offset } = cursor(marked);
        return getSignatureHelp(text, offset, false, knowledge());
    }
    const prefix = `${SCHEMA_LINE}\nresources:\n  - name: a\n    type: Microsoft.DSC.Debug/Echo\n    properties:\n      output: `;

    it('shows the signature of the enclosing function', () => {
        const help = signature(`${prefix}"[if(|`);
        assert.strictEqual(help?.label, 'if( <condition>, <value_if_true>, <value_if_false> )');
        assert.strictEqual(help?.activeParameter, 0);
        assert.strictEqual(help?.parameters.length, 3);
    });

    it('tracks the active parameter', () => {
        assert.strictEqual(signature(`${prefix}"[if(true, 'a', |`)?.activeParameter, 2);
    });

    it('keeps the last parameter active for variadic functions', () => {
        assert.strictEqual(signature(`${prefix}"[concat('a', 'b', 'c', 'd', |`)?.activeParameter, 2);
    });

    it('uses the innermost call', () => {
        assert.match(signature(`${prefix}"[concat('a', toLower(|`)?.label ?? '', /^toLower/);
    });

    it('returns nothing outside expressions', () => {
        assert.strictEqual(signature(`${prefix}plain text|`), undefined);
        assert.strictEqual(signature(`${prefix}"[concat('a', 'b')|`), undefined);
    });
});
