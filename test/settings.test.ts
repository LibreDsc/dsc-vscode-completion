// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import * as assert from 'assert';
import { describe, it } from 'mocha';
import { knowledgeOf } from '../src/knowledge';
import { buildModel, collectTypeNames } from '../src/language/docModel';
import { parse } from '../src/language/yamlDoc';
import { DEFAULT_SETTINGS, DSC_FILE_PATTERN, readSettings, settingsFromObject } from '../src/settings';
import { resource } from './helpers';

describe('Settings', () => {
    it('falls back to the defaults when nothing is set', () => {
        assert.deepStrictEqual(readSettings(() => undefined), DEFAULT_SETTINGS);
        assert.deepStrictEqual(settingsFromObject(undefined), DEFAULT_SETTINGS);
        assert.deepStrictEqual(settingsFromObject('not an object'), DEFAULT_SETTINGS);
    });

    it('reads the section the way a language client sends it', () => {
        const settings = settingsFromObject({
            path: 'C:\\tools\\dsc.exe',
            discovery: { useMcp: false, adaptedResources: false },
            validation: { enabled: false },
            codeLens: { enabled: false },
            semanticHighlighting: { enabled: false },
            server: { parseExpressions: false },
            hover: { showValues: false },
            run: { traceLevel: 'debug' },
        });
        assert.deepStrictEqual(settings, {
            dscPath: 'C:\\tools\\dsc.exe',
            useMcp: false,
            adaptedResources: false,
            validate: false,
            codeLens: false,
            semanticHighlighting: false,
            parseExpressions: false,
            hoverValues: false,
            traceLevel: 'debug',
        });
    });

    it('ignores values of the wrong type and treats an empty path as not set', () => {
        const settings = settingsFromObject({ path: '', discovery: { useMcp: 'no' }, validation: [], run: { traceLevel: 3 } });
        assert.deepStrictEqual(settings, DEFAULT_SETTINGS);
    });

    it('recognises the file names of configuration documents', () => {
        for (const name of ['a.dsc.yaml', 'a.dsc.yml', 'a.dsc.config.yaml', 'a.dsc.config.yml', 'a.dsc.json', 'A.DSC.CONFIG.JSON', '/folder/a.dsc.yaml']) {
            assert.ok(DSC_FILE_PATTERN.test(name), name);
        }
        for (const name of ['a.yaml', 'dsc.yaml', 'a.dsc.resource.json', 'a.dsc.yaml.bak']) {
            assert.ok(!DSC_FILE_PATTERN.test(name), name);
        }
    });
});

describe('What the extension knows about a document it runs', () => {
    const text = [
        'parameters:',
        '  who:',
        '    type: string',
        'resources:',
        '  - name: Outer',
        '    type: Microsoft.DSC/Group',
        '    properties:',
        '      resources:',
        '        - name: Inner',
        '          type: Microsoft.Windows/Registry',
        '          properties:',
        '            keyPath: HKCU\\Example',
        '  - name: Computed',
        "    type: \"[parameters('who')]\"",
        '',
    ].join('\n');

    it('lists every type name in a document, nested ones included', () => {
        assert.deepStrictEqual(
            collectTypeNames(parse(text)).sort(),
            ['Microsoft.DSC/Group', 'Microsoft.Windows/Registry', "[parameters('who')]", 'string'],
        );
        assert.deepStrictEqual(collectTypeNames(parse('{ "resources": [{ "name": "a", "type": "Test/Echo" }] }', true)), ['Test/Echo']);
        assert.deepStrictEqual(collectTypeNames(parse('')), []);
    });

    it('reads a document from a fixed list of resources the way the server does', () => {
        const knowledge = knowledgeOf([
            resource('Microsoft.DSC/Group', { kind: 'group' }),
            resource('Microsoft.Windows/Registry'),
        ]);
        assert.strictEqual(knowledge.getResource('microsoft.dsc/group')?.kind, 'group');
        assert.strictEqual(knowledge.getResource('Not/Listed'), undefined);
        assert.strictEqual(knowledge.getResources().length, 2);
        assert.strictEqual(knowledge.isReady(), true);

        const names = buildModel(parse(text), knowledge).instances.map(instance => instance.name);
        assert.deepStrictEqual(names.sort(), ['Computed', 'Inner', 'Outer']);
    });
});
