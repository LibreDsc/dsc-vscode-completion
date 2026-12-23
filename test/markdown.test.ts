// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import * as assert from 'assert';
import { describe, it } from 'mocha';
import { markdownToPlainText } from '../src/language/markdown';
import { clientFeatures } from '../src/server/clientFeatures';

describe('Markdown as plain text', () => {
    it('takes the marks for bold, italic and code out', () => {
        assert.strictEqual(markdownToPlainText('**output** — `string` *(required)*'), 'output — string (required)');
        assert.strictEqual(markdownToPlainText('Process **Web** (`Microsoft/OSInfo`) before this instance.'), 'Process Web (Microsoft/OSInfo) before this instance.');
        assert.strictEqual(markdownToPlainText('__bold__ and _italic_'), 'bold and italic');
    });

    it('leaves what is inside code alone', () => {
        assert.strictEqual(markdownToPlainText('Use `**kwargs` or `a_b_c` and 2 * 3 * 4'), 'Use **kwargs or a_b_c and 2 * 3 * 4');
        assert.strictEqual(
            markdownToPlainText('**n** — variable\n\n```json\n{\n  "a": "**not bold**"\n}\n```'),
            'n — variable\n\n{\n  "a": "**not bold**"\n}',
        );
    });

    it('keeps the address of a link', () => {
        assert.strictEqual(markdownToPlainText('See [the docs](https://example.com/docs).'), 'See the docs (https://example.com/docs).');
        assert.strictEqual(markdownToPlainText('[https://example.com](https://example.com)'), 'https://example.com');
    });

    it('turns rules into empty lines and headings into lines', () => {
        assert.strictEqual(markdownToPlainText('## concat\n\nJoins.\n\n---\n\nValue: `web-prod`'), 'concat\n\nJoins.\n\nValue: web-prod');
        assert.strictEqual(markdownToPlainText('one\n\n\n\ntwo\n'), 'one\n\ntwo');
    });

    it('takes escapes out and leaves names with underscores and plain text alone', () => {
        assert.strictEqual(markdownToPlainText('a \\* b \\_ c \\[d\\]'), 'a * b _ c [d]');
        assert.strictEqual(markdownToPlainText('my_resource_name and snake_case'), 'my_resource_name and snake_case');
        assert.strictEqual(markdownToPlainText('Plain text.'), 'Plain text.');
    });
});

describe('What a client said it can do', () => {
    it('assumes nothing of a client that said nothing', () => {
        for (const capabilities of [undefined, {}, { textDocument: {}, workspace: {} }]) {
            const features = clientFeatures(capabilities);
            const { insertTextModes, defaultInsertTextMode, ...flags } = features;
            assert.ok(Object.values(flags).every(value => value === false), JSON.stringify(features));
            assert.deepStrictEqual(insertTextModes, []);
            assert.strictEqual(defaultInsertTextMode, undefined);
        }
    });

    it('reads what the server acts on', () => {
        const features = clientFeatures({
            textDocument: {
                completion: {
                    insertTextMode: 2,
                    completionItem: {
                        snippetSupport: true,
                        documentationFormat: ['markdown', 'plaintext'],
                        tagSupport: { valueSet: [1] },
                        insertTextModeSupport: { valueSet: [1, 2] },
                    },
                },
                hover: { contentFormat: ['plaintext', 'markdown'] },
                signatureHelp: { signatureInformation: { documentationFormat: ['markdown'], parameterInformation: { labelOffsetSupport: true } } },
                codeAction: { codeActionLiteralSupport: { codeActionKind: { valueSet: ['quickfix'] } } },
            },
            workspace: {
                configuration: true,
                workspaceEdit: { documentChanges: true },
                didChangeConfiguration: { dynamicRegistration: true },
                didChangeWatchedFiles: { dynamicRegistration: true },
                semanticTokens: { refreshSupport: true },
                codeLens: { refreshSupport: true },
            },
        });
        const { insertTextModes, defaultInsertTextMode, ...flags } = features;
        assert.ok(Object.values(flags).every(value => value === true), JSON.stringify(features));
        assert.deepStrictEqual(insertTextModes, [1, 2]);
        assert.strictEqual(defaultInsertTextMode, 2);
    });

    it('takes a client that only reads plain text at its word', () => {
        const features = clientFeatures({
            textDocument: {
                completion: { completionItem: { documentationFormat: ['plaintext'] } },
                hover: { contentFormat: ['plaintext'] },
                signatureHelp: { signatureInformation: { documentationFormat: ['plaintext'] } },
            },
        });
        assert.strictEqual(features.completionMarkdown, false);
        assert.strictEqual(features.hoverMarkdown, false);
        assert.strictEqual(features.signatureMarkdown, false);
    });
});
