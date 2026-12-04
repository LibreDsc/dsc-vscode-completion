// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import * as assert from 'assert';
import { describe, it } from 'mocha';
import { getCursorContext } from '../src/language/context';
import { cursor } from './helpers';

function yaml(marked: string) {
    const { text, offset } = cursor(marked);
    return { text, context: getCursorContext(text, offset, false) };
}

function json(marked: string) {
    const { text, offset } = cursor(marked);
    return { text, context: getCursorContext(text, offset, true) };
}

describe('Cursor context', () => {
    describe('YAML', () => {
        it('finds a key position in an empty document', () => {
            const { context } = yaml('|');
            assert.strictEqual(context?.role, 'key');
            assert.deepStrictEqual(context?.path, []);
            assert.deepStrictEqual(context?.siblingKeys, []);
        });

        it('lists sibling keys at the document root', () => {
            const { context } = yaml('$schema: x\nresources: []\npar|');
            assert.strictEqual(context?.role, 'key');
            assert.deepStrictEqual(context?.path, []);
            assert.strictEqual(context?.partial, 'par');
            assert.deepStrictEqual(context?.siblingKeys, ['$schema', 'resources']);
        });

        it('finds the first key of a new sequence item', () => {
            const { context } = yaml('resources:\n  - name: a\n    type: A/B\n  - |');
            assert.strictEqual(context?.role, 'key');
            assert.deepStrictEqual(context?.path, ['resources', 1]);
            assert.strictEqual(context?.newItem, true);
            assert.strictEqual(context?.keyColumn, 4);
            assert.strictEqual(context?.lineIndent, 2);
        });

        it('finds a key position inside properties', () => {
            const { context } = yaml('resources:\n  - name: a\n    type: A/B\n    properties:\n      keyPath: x\n      val|');
            assert.strictEqual(context?.role, 'key');
            assert.deepStrictEqual(context?.path, ['resources', 0, 'properties']);
            assert.deepStrictEqual(context?.siblingKeys, ['keyPath']);
        });

        it('finds a key position on a blank line below a key without a value', () => {
            const { context } = yaml('resources:\n  - name: a\n    type: A/B\n    properties:\n      |\n  - name: b');
            assert.strictEqual(context?.role, 'key');
            assert.deepStrictEqual(context?.path, ['resources', 0, 'properties']);
        });

        it('finds a value position after a key', () => {
            const { text, context } = yaml('resources:\n  - name: a\n    type: Micro|');
            assert.strictEqual(context?.role, 'value');
            assert.deepStrictEqual(context?.path, ['resources', 0, 'type']);
            assert.strictEqual(context?.partial, 'Micro');
            assert.strictEqual(text.slice(context!.replace.start, context!.replace.end), 'Micro');
        });

        it('finds a value position after a key on a sequence item line', () => {
            const { context } = yaml('resources:\n  - type: |');
            assert.strictEqual(context?.role, 'value');
            assert.deepStrictEqual(context?.path, ['resources', 0, 'type']);
            assert.strictEqual(context?.keyColumn, 4);
        });

        it('handles a key without a trailing space', () => {
            const { context } = yaml('resources:\n  - name: a\n    type:|');
            assert.strictEqual(context?.role, 'value');
            assert.deepStrictEqual(context?.path, ['resources', 0, 'type']);
        });

        it('recognises a quoted value and its closing quote', () => {
            const { text, context } = yaml('resources:\n  - name: a\n    type: "Micro|soft"');
            assert.strictEqual(context?.quote, '"');
            assert.strictEqual(context?.hasClosingQuote, true);
            assert.strictEqual(text.slice(context!.replace.start, context!.replace.end), 'Microsoft');
            assert.strictEqual(text.slice(context!.valueRange.start, context!.valueRange.end), '"Microsoft"');
        });

        it('detects an expression that is being typed', () => {
            const { text, context } = yaml('resources:\n  - name: a\n    type: A/B\n    properties:\n      output: "[concat(par|"');
            assert.deepStrictEqual(context?.path, ['resources', 0, 'properties', 'output']);
            assert.strictEqual(context?.expression?.cursor.kind, 'function');
            assert.strictEqual(context?.expression?.cursor.partial, 'par');
            assert.strictEqual(text.slice(context!.expression!.replace.start, context!.expression!.replace.end), 'par');
        });

        it('treats a quoted scalar in a sequence as a value', () => {
            const { context } = yaml("resources:\n  - name: a\n    type: A/B\n    dependsOn:\n      - \"[resourceId('|");
            assert.strictEqual(context?.role, 'value');
            assert.deepStrictEqual(context?.path, ['resources', 0, 'dependsOn', 0]);
            assert.strictEqual(context?.expression?.cursor.kind, 'string');
        });

        it('only replaces the name when the line already has a colon', () => {
            const { text, context } = yaml('resources:\n  - name: a\n    ty|pe: A/B');
            assert.strictEqual(context?.role, 'key');
            assert.strictEqual(context?.hasColon, true);
            assert.strictEqual(text.slice(context!.replace.start, context!.replace.end), 'type');
            assert.deepStrictEqual(context?.siblingKeys, ['name']);
        });

        it('ignores comment lines', () => {
            assert.strictEqual(yaml('# comm|ent').context, undefined);
        });

        it('copes with CRLF line endings', () => {
            const { context } = yaml('resources:\r\n  - name: a\r\n    type: |\r\n    properties:\r\n      x: 1\r\n');
            assert.strictEqual(context?.role, 'value');
            assert.deepStrictEqual(context?.path, ['resources', 0, 'type']);
        });
    });

    describe('JSON', () => {
        it('finds a key position inside quotes', () => {
            const { context } = json('{\n  "resources": [\n    { "name": "a", "type": "A/B", "properties": { "key|" } }\n  ]\n}');
            assert.strictEqual(context?.role, 'key');
            assert.deepStrictEqual(context?.path, ['resources', 0, 'properties']);
            assert.strictEqual(context?.partial, 'key');
            assert.strictEqual(context?.quote, '"');
        });

        it('finds a key position without quotes', () => {
            const { context } = json('{\n  "$schema": "x",\n  |\n}');
            assert.strictEqual(context?.role, 'key');
            assert.deepStrictEqual(context?.path, []);
            assert.deepStrictEqual(context?.siblingKeys, ['$schema']);
        });

        it('finds a value position inside a string', () => {
            const { text, context } = json('{ "resources": [ { "type": "Micro|soft" } ] }');
            assert.strictEqual(context?.role, 'value');
            assert.deepStrictEqual(context?.path, ['resources', 0, 'type']);
            assert.strictEqual(context?.partial, 'Micro');
            assert.strictEqual(text.slice(context!.replace.start, context!.replace.end), 'Microsoft');
        });

        it('finds a value position after a colon', () => {
            const { context } = json('{ "resources": [ { "name": "a" }, { "name": | } ] }');
            assert.strictEqual(context?.role, 'value');
            assert.deepStrictEqual(context?.path, ['resources', 1, 'name']);
        });

        it('detects expressions in strings', () => {
            const { context } = json('{ "variables": { "x": "[conc|" } }');
            assert.strictEqual(context?.expression?.cursor.kind, 'function');
            assert.strictEqual(context?.expression?.cursor.partial, 'conc');
        });
    });
});
