// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import * as assert from 'assert';
import { describe, it } from 'mocha';
import { indentInsertedText } from '../src/server/languageFeatures';

const AS_IS = 1;
const ADJUST = 2;

describe('Indentation of a suggestion with several lines', () => {
    const text = 'dependsOn:\n  - ';
    const indented = 'dependsOn:\n      - ';
    const none = { insertTextModes: [], defaultInsertTextMode: undefined };

    it('is left to a client that can be told to add it', () => {
        const client = { insertTextModes: [AS_IS, ADJUST] as (1 | 2)[], defaultInsertTextMode: undefined };
        for (const isSnippet of [true, false]) {
            assert.deepStrictEqual(indentInsertedText(text, '    ', isSnippet, client), { text, mode: ADJUST });
        }
    });

    it('is in the text for a client that takes the text as it is', () => {
        const client = { insertTextModes: [AS_IS] as (1 | 2)[], defaultInsertTextMode: undefined };
        for (const isSnippet of [true, false]) {
            assert.deepStrictEqual(indentInsertedText(text, '    ', isSnippet, client), { text: indented, mode: AS_IS });
        }
        assert.deepStrictEqual(indentInsertedText(text, '    ', true, { insertTextModes: [], defaultInsertTextMode: AS_IS }), { text: indented });
    });

    it('is added to plain text, and not to a snippet, for a client that says nothing', () => {
        assert.deepStrictEqual(indentInsertedText(text, '    ', false, none), { text: indented });
        assert.deepStrictEqual(indentInsertedText(text, '    ', true, none), { text });
        // Unless the client said that it always adds it.
        assert.deepStrictEqual(indentInsertedText(text, '    ', false, { insertTextModes: [], defaultInsertTextMode: ADJUST }), { text });
    });

    it('does not matter for a single line', () => {
        assert.deepStrictEqual(indentInsertedText('name: ', '    ', false, { insertTextModes: [AS_IS, ADJUST], defaultInsertTextMode: undefined }), { text: 'name: ' });
    });
});
