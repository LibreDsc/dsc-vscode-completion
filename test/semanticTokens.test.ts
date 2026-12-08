// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import * as assert from 'assert';
import { describe, it } from 'mocha';
import { SemanticTokenSpec, getSemanticTokens } from '../src/language/semanticTokens';
import { LineIndex } from '../src/language/text';
import { parse } from '../src/language/yamlDoc';
import { ExpressionParseResult } from '../src/types';
import { SCHEMA_LINE, knowledge } from './helpers';

interface RenderedToken {
    text: string;
    type: string;
    modifiers: string[];
    line: number;
    startChar: number;
}

function collect(
    text: string,
    isJson = false,
    parsedExpressions?: ReadonlyMap<string, ExpressionParseResult>,
): RenderedToken[] {
    const parsed = parse(text, isJson);
    const specs = getSemanticTokens(parsed, knowledge(), parsedExpressions);
    assertValidTokenStream(specs, parsed.lines);
    return specs.map(spec => {
        const lineText = parsed.lines.lineText(spec.line);
        return {
            text: lineText.slice(spec.startChar, spec.startChar + spec.length),
            type: spec.type,
            modifiers: spec.modifiers,
            line: spec.line,
            startChar: spec.startChar,
        };
    });
}

function assertValidTokenStream(tokens: SemanticTokenSpec[], lines: LineIndex): void {
    for (let i = 0; i < tokens.length; i++) {
        const curr = tokens[i];
        assert.ok(curr.length > 0, `Token ${i} has non-positive length`);
        assert.ok(curr.line >= 0 && curr.line < lines.lineCount, `Token ${i} line out of range`);
        const lineLen = lines.lineText(curr.line).length;
        assert.ok(curr.startChar >= 0 && curr.startChar + curr.length <= lineLen, `Token ${i} exceeds line bounds`);
        if (i > 0) {
            const prev = tokens[i - 1];
            const ordered = prev.line < curr.line || (prev.line === curr.line && prev.startChar + prev.length <= curr.startChar);
            assert.ok(ordered, `Token ${i} overlaps or is out of order: ${JSON.stringify(prev)} before ${JSON.stringify(curr)}`);
        }
    }
}

const HEAD = `${SCHEMA_LINE}\nresources:\n  - name: a\n    type: Microsoft.DSC.Debug/Echo\n    properties:\n      output: `;

describe('Semantic tokens', () => {
    it('highlights built-in functions, semantic references, literals, and punctuation in YAML', () => {
        const text = `${HEAD}"[concat(parameters('prefix'), variables('region'), 42, true)]"`;
        const tokens = collect(text).map(t => [t.text, t.type, ...t.modifiers]);
        assert.deepStrictEqual(tokens, [
            ['[', 'dscExpressionBracket'],
            ['concat', 'dscExpressionFunction', 'defaultLibrary'],
            ['(', 'dscExpressionPunctuation'],
            ['parameters', 'dscExpressionFunction', 'defaultLibrary'],
            ['(', 'dscExpressionPunctuation'],
            ["'", 'string'],
            ['prefix', 'parameter'],
            ["'", 'string'],
            [')', 'dscExpressionPunctuation'],
            [',', 'dscExpressionPunctuation'],
            ['variables', 'dscExpressionFunction', 'defaultLibrary'],
            ['(', 'dscExpressionPunctuation'],
            ["'", 'string'],
            ['region', 'variable'],
            ["'", 'string'],
            [')', 'dscExpressionPunctuation'],
            [',', 'dscExpressionPunctuation'],
            ['42', 'number'],
            [',', 'dscExpressionPunctuation'],
            ['true', 'keyword'],
            [')', 'dscExpressionPunctuation'],
            [']', 'dscExpressionBracket'],
        ]);
    });

    it('highlights resourceId type and instance name arguments semantically', () => {
        const text = `${HEAD}"[reference(resourceId('Microsoft.Windows/Registry', 'reg')).actualState[0]]"`;
        const tokens = collect(text).map(t => [t.text, t.type]);
        assert.deepStrictEqual(tokens, [
            ['[', 'dscExpressionBracket'],
            ['reference', 'dscExpressionFunction'],
            ['(', 'dscExpressionPunctuation'],
            ['resourceId', 'dscExpressionFunction'],
            ['(', 'dscExpressionPunctuation'],
            ["'", 'string'],
            ['Microsoft.Windows/Registry', 'type'],
            ["'", 'string'],
            [',', 'dscExpressionPunctuation'],
            ["'", 'string'],
            ['reg', 'variable'],
            ["'", 'string'],
            [')', 'dscExpressionPunctuation'],
            [')', 'dscExpressionPunctuation'],
            ['.', 'dscExpressionPunctuation'],
            ['actualState', 'dscExpressionProperty'],
            ['[', 'dscExpressionPunctuation'],
            ['0', 'number'],
            [']', 'dscExpressionPunctuation'],
            [']', 'dscExpressionBracket'],
        ]);
    });

    it('maps single-quoted YAML expressions accurately through doubled quote escapes', () => {
        const text = `${HEAD}'[concat(''it''''s'', parameters(''prefix''))]'`;
        const tokens = collect(text).map(t => [t.text, t.type]);
        assert.deepStrictEqual(tokens, [
            ['[', 'dscExpressionBracket'],
            ['concat', 'dscExpressionFunction'],
            ['(', 'dscExpressionPunctuation'],
            ["''it''''s''", 'string'],
            [',', 'dscExpressionPunctuation'],
            ['parameters', 'dscExpressionFunction'],
            ['(', 'dscExpressionPunctuation'],
            ["''", 'string'],
            ['prefix', 'parameter'],
            ["''", 'string'],
            [')', 'dscExpressionPunctuation'],
            [')', 'dscExpressionPunctuation'],
            [']', 'dscExpressionBracket'],
        ]);
    });

    it('highlights user-defined functions with namespace and without defaultLibrary', () => {
        const text = `${SCHEMA_LINE}
functions:
  - namespace: Contoso
    members:
      greet:
        parameters:
          - name: who
            type: string
        output:
          type: string
          value: "[concat('Hi ', parameters('who'))]"
resources:
  - name: a
    type: Microsoft.DSC.Debug/Echo
    properties:
      output: "[Contoso.greet('world')]"
`;
        const rendered = collect(text);
        const call = rendered.slice(-7);
        assert.deepStrictEqual(call.map(t => [t.text, t.type, ...t.modifiers]), [
            ['[', 'dscExpressionBracket'],
            ['Contoso', 'dscExpressionNamespace'],
            ['.', 'dscExpressionPunctuation'],
            ['greet', 'dscExpressionFunction'],
            ['(', 'dscExpressionPunctuation'],
            ["'world'", 'string'],
            [')', 'dscExpressionPunctuation'],
            [']', 'dscExpressionBracket'],
        ].slice(-7));
        const nsToken = rendered.find(t => t.text === 'Contoso');
        const fnToken = rendered.find(t => t.text === 'greet');
        assert.strictEqual(nsToken?.type, 'dscExpressionNamespace');
        assert.deepStrictEqual(fnToken?.modifiers, []);
    });

    it('highlights expressions in JSON documents with escapes', () => {
        const text = `{
  "$schema": "https://aka.ms/dsc/schemas/v3/bundled/config/document.json",
  "resources": [
    {
      "name": "a",
      "type": "Microsoft.DSC.Debug/Echo",
      "properties": {
        "output": "[concat('say \\"hi\\"', parameters('x'))]"
      }
    }
  ]
}`;
        const rendered = collect(text, true);
        assert.deepStrictEqual(rendered.map(t => [t.text, t.type]), [
            ['[', 'dscExpressionBracket'],
            ['concat', 'dscExpressionFunction'],
            ['(', 'dscExpressionPunctuation'],
            ['\'say \\"hi\\"\'', 'string'],
            [',', 'dscExpressionPunctuation'],
            ['parameters', 'dscExpressionFunction'],
            ['(', 'dscExpressionPunctuation'],
            ["'", 'string'],
            ['x', 'parameter'],
            ["'", 'string'],
            [')', 'dscExpressionPunctuation'],
            [')', 'dscExpressionPunctuation'],
            [']', 'dscExpressionBracket'],
        ]);
    });

    it('supports multiline YAML block literal, folded, and quoted expressions', () => {
        const block = `${HEAD}|-\r\n        [concat(\r\n          parameters('first'),\r\n          'line1\r\n          line2'\r\n        )]`;
        const blockTokens = collect(block);
        assert.deepStrictEqual(blockTokens.map(t => [t.line, t.text, t.type]), [
            [6, '[', 'dscExpressionBracket'],
            [6, 'concat', 'dscExpressionFunction'],
            [6, '(', 'dscExpressionPunctuation'],
            [7, 'parameters', 'dscExpressionFunction'],
            [7, '(', 'dscExpressionPunctuation'],
            [7, "'", 'string'],
            [7, 'first', 'parameter'],
            [7, "'", 'string'],
            [7, ')', 'dscExpressionPunctuation'],
            [7, ',', 'dscExpressionPunctuation'],
            [8, "'line1", 'string'],
            [9, "line2'", 'string'],
            [10, ')', 'dscExpressionPunctuation'],
            [10, ']', 'dscExpressionBracket'],
        ]);

        const quoted = `${HEAD}"[concat(\n        'a',\n        'b')]"\n`;
        const quotedTokens = collect(quoted);
        assert.deepStrictEqual(quotedTokens.map(t => [t.line, t.text, t.type]), [
            [5, '[', 'dscExpressionBracket'],
            [5, 'concat', 'dscExpressionFunction'],
            [5, '(', 'dscExpressionPunctuation'],
            [6, "'a'", 'string'],
            [6, ',', 'dscExpressionPunctuation'],
            [7, "'b'", 'string'],
            [7, ')', 'dscExpressionPunctuation'],
            [7, ']', 'dscExpressionBracket'],
        ]);

        const singleQuoted = `${HEAD}'[concat(\n        ''a'',\n        ''b'')]'\n`;
        const singleQuotedTokens = collect(singleQuoted);
        assert.deepStrictEqual(singleQuotedTokens.map(t => [t.line, t.text, t.type]), [
            [5, '[', 'dscExpressionBracket'],
            [5, 'concat', 'dscExpressionFunction'],
            [5, '(', 'dscExpressionPunctuation'],
            [6, "''a''", 'string'],
            [6, ',', 'dscExpressionPunctuation'],
            [7, "''b''", 'string'],
            [7, ')', 'dscExpressionPunctuation'],
            [7, ']', 'dscExpressionBracket'],
        ]);

        const folded = `${HEAD}>-\n        [concat(\n          'a',\n          'b'\n        )]\n`;
        const foldedTokens = collect(folded);
        assert.deepStrictEqual(foldedTokens.map(t => [t.text, t.type]), [
            ['[', 'dscExpressionBracket'],
            ['concat', 'dscExpressionFunction'],
            ['(', 'dscExpressionPunctuation'],
            ["'a'", 'string'],
            [',', 'dscExpressionPunctuation'],
            ["'b'", 'string'],
            [')', 'dscExpressionPunctuation'],
            [']', 'dscExpressionBracket'],
        ]);
    });

    it('ignores escaped brackets, non-expression sections, and unquoted YAML sequences', () => {
        const text = `${SCHEMA_LINE}
metadata:
  note: "[concat('a', 'b')]"
resources:
  - name: a
    type: Microsoft.DSC.Debug/Echo
    properties:
      output: "[[concat('a', 'b')]"
      other: [concat('a', 'b')]
`;
        assert.deepStrictEqual(collect(text), []);
    });

    it('keeps highlighting incomplete expressions while typing', () => {
        const text = `${HEAD}"[concat(parameters('pre"`;
        const rendered = collect(text);
        assert.deepStrictEqual(rendered.map(t => [t.text, t.type]), [
            ['[', 'dscExpressionBracket'],
            ['concat', 'dscExpressionFunction'],
            ['(', 'dscExpressionPunctuation'],
            ['parameters', 'dscExpressionFunction'],
            ['(', 'dscExpressionPunctuation'],
            ["'", 'string'],
            ['pre', 'parameter'],
        ]);
    });

    it('resets unrecognized characters inside expressions out of string color', () => {
        const text = `${HEAD}"[add(1 + 2)]"`;
        const rendered = collect(text);
        assert.deepStrictEqual(rendered.map(t => [t.text, t.type]), [
            ['[', 'dscExpressionBracket'],
            ['add', 'dscExpressionFunction'],
            ['(', 'dscExpressionPunctuation'],
            ['1', 'number'],
            ['+', 'dscExpressionPunctuation'],
            ['2', 'number'],
            [')', 'dscExpressionPunctuation'],
            [']', 'dscExpressionBracket'],
        ]);
    });

    it('uses server-provided tokens (including unknown and UTF-16 spans) with local fallback', () => {
        const serverExpr = "[concat('é😀', parameters('prefix'), ?)]";
        const fallbackExpr = "[variables('region')]";
        const text = `${SCHEMA_LINE}
resources:
  - name: a
    type: Microsoft.DSC.Debug/Echo
    properties:
      first: "${serverExpr}"
      second: "${fallbackExpr}"
`;
        const serverMap = new Map<string, ExpressionParseResult>([
            [
                serverExpr,
                {
                    isExpression: true,
                    valid: false,
                    tokens: [
                        { kind: 'bracket', outer: true, start: 0, end: 1 },
                        { kind: 'function', callName: 'concat', start: 1, end: 7 },
                        { kind: 'paren', start: 7, end: 8 },
                        { kind: 'string', callName: 'concat', argIndex: 0, start: 8, end: 13 },
                        { kind: 'comma', start: 13, end: 14 },
                        { kind: 'function', callName: 'parameters', start: 15, end: 25 },
                        { kind: 'paren', start: 25, end: 26 },
                        { kind: 'string', callName: 'parameters', argIndex: 0, start: 26, end: 34 },
                        { kind: 'paren', start: 34, end: 35 },
                        { kind: 'comma', start: 35, end: 36 },
                        { kind: 'unknown', start: 37, end: 38 },
                        { kind: 'paren', start: 38, end: 39 },
                        { kind: 'bracket', outer: true, start: 39, end: 40 },
                    ],
                    errors: [{ message: 'Unexpected syntax', code: 'syntax_error', start: 37, end: 38 }],
                },
            ],
        ]);

        const rendered = collect(text, false, serverMap);
        assert.deepStrictEqual(rendered.map(t => [t.text, t.type]), [
            ['[', 'dscExpressionBracket'],
            ['concat', 'dscExpressionFunction'],
            ['(', 'dscExpressionPunctuation'],
            ["'é😀'", 'string'],
            [',', 'dscExpressionPunctuation'],
            ['parameters', 'dscExpressionFunction'],
            ['(', 'dscExpressionPunctuation'],
            ["'", 'string'],
            ['prefix', 'parameter'],
            ["'", 'string'],
            [')', 'dscExpressionPunctuation'],
            [',', 'dscExpressionPunctuation'],
            ['?', 'dscExpressionPunctuation'],
            [')', 'dscExpressionPunctuation'],
            [']', 'dscExpressionBracket'],
            ['[', 'dscExpressionBracket'],
            ['variables', 'dscExpressionFunction'],
            ['(', 'dscExpressionPunctuation'],
            ["'", 'string'],
            ['region', 'variable'],
            ["'", 'string'],
            [')', 'dscExpressionPunctuation'],
            [']', 'dscExpressionBracket'],
        ]);
    });

    it('highlights block scalars with trailing extra whitespace beyond base indent', () => {
        const text = `${HEAD}|\n        [concat('a', 'b')]\n          \n`;
        const rendered = collect(text);
        assert.deepStrictEqual(rendered.map(t => [t.text, t.type]), [
            ['[', 'dscExpressionBracket'],
            ['concat', 'dscExpressionFunction'],
            ['(', 'dscExpressionPunctuation'],
            ["'a'", 'string'],
            [',', 'dscExpressionPunctuation'],
            ["'b'", 'string'],
            [')', 'dscExpressionPunctuation'],
            [']', 'dscExpressionBracket'],
        ]);
    });

    it('keeps highlighting while an outer YAML quote is unclosed', () => {
        const doubleUnclosed = `${HEAD}"[concat('a'`;
        assert.deepStrictEqual(collect(doubleUnclosed).map(t => [t.text, t.type]), [
            ['[', 'dscExpressionBracket'],
            ['concat', 'dscExpressionFunction'],
            ['(', 'dscExpressionPunctuation'],
            ["'a", 'string'],
        ]);

        const singleUnclosed = `${HEAD}'[concat(''a''`;
        assert.deepStrictEqual(collect(singleUnclosed).map(t => [t.text, t.type]), [
            ['[', 'dscExpressionBracket'],
            ['concat', 'dscExpressionFunction'],
            ['(', 'dscExpressionPunctuation'],
            ["''a'", 'string'],
        ]);
    });

    it('highlights expressions in JSONC with line and block comments before keys', () => {
        const text = `{
  // Top-level comment
  /* Block comment */
  "resources": [
    {
      "name": "a",
      "type": "Microsoft.DSC.Debug/Echo",
      "properties": {
        // Property comment with "quotes"
        "output": "[concat('a', parameters('x'))]"
      }
    }
  ]
}`;
        const rendered = collect(text, true);
        assert.deepStrictEqual(rendered.map(t => [t.text, t.type]), [
            ['[', 'dscExpressionBracket'],
            ['concat', 'dscExpressionFunction'],
            ['(', 'dscExpressionPunctuation'],
            ["'a'", 'string'],
            [',', 'dscExpressionPunctuation'],
            ['parameters', 'dscExpressionFunction'],
            ['(', 'dscExpressionPunctuation'],
            ["'", 'string'],
            ['x', 'parameter'],
            ["'", 'string'],
            [')', 'dscExpressionPunctuation'],
            [')', 'dscExpressionPunctuation'],
            [']', 'dscExpressionBracket'],
        ]);
    });
});
