// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import * as assert from 'assert';
import { describe, it } from 'mocha';
import { parse } from 'yaml';
import { documentFormat, isConfigurationDocument, isConfigurationSchema, schemaOf } from '../src/language/documentKind';

const CONFIG_SCHEMA = 'https://aka.ms/dsc/schemas/v3/bundled/config/document.json';

describe('What kind of document a file is', () => {
    it('tells YAML from JSON by what the client says, and else by the file name', () => {
        assert.strictEqual(documentFormat('/f/a.dsc.yaml', 'yaml'), 'yaml');
        assert.strictEqual(documentFormat('/f/a.dsc.json', 'json'), 'json');
        assert.strictEqual(documentFormat('/f/a.dsc.json', 'jsonc'), 'json');
        // The client's word counts first: an untitled document has no extension to go by.
        assert.strictEqual(documentFormat('Untitled-1', 'yaml'), 'yaml');
        assert.strictEqual(documentFormat('/f/settings', 'JSON'), 'json');
        // Editors name languages their own way, or not at all.
        assert.strictEqual(documentFormat('/f/a.dsc.yml', 'yaml.ansible'), 'yaml');
        assert.strictEqual(documentFormat('/f/a.dsc.config.JSON', 'plaintext'), 'json');
        assert.strictEqual(documentFormat('/f/a.jsonc', undefined), 'json');
        assert.strictEqual(documentFormat('/f/a.dsc.md', 'markdown'), undefined);
        assert.strictEqual(documentFormat('/f/notes.txt', ''), undefined);
    });

    it('finds the $schema a document starts with', () => {
        assert.strictEqual(schemaOf(`$schema: ${CONFIG_SCHEMA}\nresources: []\n`), CONFIG_SCHEMA);
        assert.strictEqual(schemaOf(`# A comment\n---\n"$schema": "${CONFIG_SCHEMA}"\n`), CONFIG_SCHEMA);
        assert.strictEqual(schemaOf(`'$schema': '${CONFIG_SCHEMA}' # why\n`), CONFIG_SCHEMA);
        assert.strictEqual(schemaOf(`{\n  "$schema": "${CONFIG_SCHEMA}",\n  "resources": []\n}`), CONFIG_SCHEMA);
        assert.strictEqual(schemaOf(`{"resources":[],"$schema":"${CONFIG_SCHEMA}"}`), CONFIG_SCHEMA);
        assert.strictEqual(schemaOf('resources: []\n'), undefined);
        assert.strictEqual(schemaOf('schema: https://example.com\nmy$schema: x\n'), undefined);
        // Only the start of a document is read.
        assert.strictEqual(schemaOf(`${'# padding\n'.repeat(1000)}$schema: ${CONFIG_SCHEMA}\n`), undefined);
    });

    it('finds it in every way it can be written', () => {
        const documents = [
            `\uFEFF$schema: ${CONFIG_SCHEMA}\nresources: []\n`,
            `%YAML 1.2\n---\n$schema: ${CONFIG_SCHEMA}\n`,
            `resources:\n- name: a\n  type: b/c\n$schema: ${CONFIG_SCHEMA}\n`,
            `  resources: []\n  $schema: ${CONFIG_SCHEMA}\n`,
            `$schema:\n  ${CONFIG_SCHEMA}\nresources: []\n`,
            `$schema: # why\n  "${CONFIG_SCHEMA}"\n`,
            `# Comment\r\n\r\n$schema : ${CONFIG_SCHEMA}\r\nresources: []\r\n`,
            `{ $schema: ${CONFIG_SCHEMA}, resources: [] }`,
            `{ 'it''s': [{ a: '}' }], '$schema': '${CONFIG_SCHEMA}' }`,
            `---\n{ "a": "\\"}", "$schema" : "${CONFIG_SCHEMA.replace(/\//g, '\\/')}" }`,
        ];
        for (const text of documents) {
            assert.strictEqual(schemaOf(text), CONFIG_SCHEMA, text);
            // What a real parser makes of the same text.
            assert.strictEqual((parse(text) as Record<string, unknown>).$schema, CONFIG_SCHEMA, text);
        }
        // JSON with comments, which YAML doesn't know.
        assert.strictEqual(schemaOf(`// Comment\n/* { "$schema": "x" } */\n{\n  // "$schema": "y",\n  "$schema": "${CONFIG_SCHEMA}"\n}`), CONFIG_SCHEMA);
    });

    it('leaves a $schema alone that is not a property of the document itself', () => {
        const documents = [
            // In a comment.
            `# $schema: ${CONFIG_SCHEMA}\nservices: {}\n`,
            `services: {} # $schema: ${CONFIG_SCHEMA}\n`,
            // In a block of text, such as a script that writes a document.
            `jobs:\n  build:\n    steps:\n      - run: |\n          cat > web.dsc.yaml <<EOF\n          $schema: ${CONFIG_SCHEMA}\n          resources: []\n          EOF\n`,
            `script: |\n  $schema: ${CONFIG_SCHEMA}\nname: x\n`,
            // In a nested object.
            `template:\n  $schema: ${CONFIG_SCHEMA}\n`,
            `- $schema: ${CONFIG_SCHEMA}\n`,
            `{ "name": "x", "template": { "$schema": "${CONFIG_SCHEMA}" } }`,
            `[{ "$schema": "${CONFIG_SCHEMA}" }]`,
            // As a value.
            `{ "key": "$schema", "value": "${CONFIG_SCHEMA}" }`,
            // In a second document in the same file.
            `name: x\n---\n$schema: ${CONFIG_SCHEMA}\n`,
        ];
        for (const text of documents) {
            assert.strictEqual(schemaOf(text), undefined, text);
            assert.ok(!isConfigurationDocument('/f/other.yaml', 'yaml', () => text), text);
        }
        // A comment about another schema doesn't hide the real one.
        assert.strictEqual(schemaOf(`# $schema: https://example.com/old.json\n$schema: ${CONFIG_SCHEMA}\n`), CONFIG_SCHEMA);
    });

    it('copes with text that stops half way or is no document at all', () => {
        for (const text of ['', ' ', '\n', '{', '{ "$schema', '{ "$schema"', '{ "$schema":', '{ "$schema": "https://aka', '$schema', '$schema:', '$schema: "https://aka', '}', ']]', '{{ template }}', '/* open', '---', '--- |\n text', ':::', "'"]) {
            assert.ok(!isConfigurationSchema(schemaOf(text)), JSON.stringify(text));
        }
    });

    it('knows the schemas of a configuration document from other schemas', () => {
        for (const schema of [
            CONFIG_SCHEMA,
            'https://aka.ms/dsc/schemas/v3/config/document.json',
            'https://aka.ms/dsc/schemas/v3.1/bundled/config/document.vscode.json',
            'https://aka.ms/dsc/schemas/v3.0.0/config/document.json',
            'https://raw.githubusercontent.com/PowerShell/DSC/main/schemas/v3/bundled/config/document.json',
            'https://raw.githubusercontent.com/PowerShell/DSC/main/schemas/2024/04/config/document.json',
            'https://raw.githubusercontent.com/PowerShell/DSC/main/schemas/2023/10/bundled/config/document.json',
            ` ${CONFIG_SCHEMA.toUpperCase()} `,
        ]) {
            assert.ok(isConfigurationSchema(schema), schema);
        }
        for (const schema of [
            undefined,
            '',
            'https://json-schema.org/draft/2020-12/schema',
            'https://aka.ms/dsc/schemas/v3/bundled/resource/manifest.json',
            'https://aka.ms/dsc/schemas/v3/bundled/outputs/config/get.json',
            'https://example.com/dsc/schemas/v3/config/document.json',
            'https://aka.ms/dsc/schemas/v3/config/document.json.bak',
        ]) {
            assert.ok(!isConfigurationSchema(schema), String(schema));
        }
    });

    it('takes a document for a configuration document by its name, or else by its $schema', () => {
        let read = 0;
        const text = (value: string) => (): string => {
            read++;
            return value;
        };
        // The name settles it; the text isn't even read.
        assert.ok(isConfigurationDocument('/f/web.dsc.yaml', 'yaml', text('anything: true\n')));
        assert.ok(isConfigurationDocument('/f/WEB.DSC.CONFIG.JSON', 'json', text('{}')));
        assert.ok(isConfigurationDocument('/f/web.dsc.yml', 'some-editor-yaml', text('')));
        assert.strictEqual(read, 0);

        // Any other YAML or JSON file is one when it says so itself.
        assert.ok(isConfigurationDocument('/f/web.yaml', 'yaml', text(`$schema: ${CONFIG_SCHEMA}\nresources: []\n`)));
        assert.ok(isConfigurationDocument('/f/web.json', 'json', text(`{ "$schema": "${CONFIG_SCHEMA}" }`)));
        assert.ok(isConfigurationDocument('Untitled-1', 'yaml', text(`$schema: ${CONFIG_SCHEMA}\n`)));

        // And is left alone when it doesn't.
        assert.ok(!isConfigurationDocument('/f/docker-compose.yaml', 'yaml', text('services: {}\n')));
        assert.ok(!isConfigurationDocument('/f/package.json', 'json', text('{ "name": "x" }')));
        assert.ok(!isConfigurationDocument('/f/echo.dsc.resource.json', 'json', text('{ "$schema": "https://aka.ms/dsc/schemas/v3/bundled/resource/manifest.json" }')));
        // Something that isn't YAML or JSON is never one, whatever it is called or contains.
        assert.ok(!isConfigurationDocument('/f/web.dsc.yaml.md', 'markdown', text(`$schema: ${CONFIG_SCHEMA}\n`)));
    });
});
