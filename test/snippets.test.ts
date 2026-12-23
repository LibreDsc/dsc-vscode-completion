// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import * as assert from 'assert';
import { describe, it } from 'mocha';
import { snippetToPlainText } from '../src/language/snippets';

describe('Snippets as plain text', () => {
    it('takes tab stops out', () => {
        assert.strictEqual(snippetToPlainText('concat($1)$0'), 'concat()');
        assert.strictEqual(snippetToPlainText('\n  - $0'), '\n  - ');
        assert.strictEqual(snippetToPlainText("resourceId('$1', '$2')$0"), "resourceId('', '')");
        assert.strictEqual(snippetToPlainText('{${1}}'), '{}');
    });

    it('keeps the default text of a placeholder', () => {
        assert.strictEqual(snippetToPlainText('name: ${1:name}\n  type: $0'), 'name: name\n  type: ');
        assert.strictEqual(snippetToPlainText('"${1:value}"'), '"value"');
        assert.strictEqual(snippetToPlainText('${1:a \\} b}'), 'a } b');
    });

    it('takes the first option of a choice', () => {
        assert.strictEqual(snippetToPlainText('ensure: ${1|Present,Absent|}'), 'ensure: Present');
        assert.strictEqual(snippetToPlainText('${2|"a\\,b","c"|} $0'), '"a,b" ');
        assert.strictEqual(snippetToPlainText('${1|one|}'), 'one');
    });

    it('takes escapes out and leaves other text alone', () => {
        assert.strictEqual(snippetToPlainText('\\$schema: https://example.com/schema.json'), '$schema: https://example.com/schema.json');
        assert.strictEqual(snippetToPlainText('C:\\\\temp \\} $x ${y}'), 'C:\\temp } $x ${y}');
        assert.strictEqual(snippetToPlainText('plain text'), 'plain text');
    });
});
