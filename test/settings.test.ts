// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import * as assert from 'assert';
import { describe, it } from 'mocha';
import { knowledgeOf } from '../src/knowledge';
import { buildModel, collectTypeNames } from '../src/language/docModel';
import { parse } from '../src/language/yamlDoc';
import { DEFAULT_SETTINGS, DSC_FILE_PATTERN, documentGlobs, dscSection, mergeSections, pushedDscSection, readSettings, settingsFromObject } from '../src/settings';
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

    it('takes the settings as the section itself or with the section under its name', () => {
        const section = { path: '/opt/dsc', validation: { enabled: false } };
        assert.deepStrictEqual(dscSection(section), section);
        assert.deepStrictEqual(dscSection({ dsc: section, yaml: { format: { enable: true } } }), section);
        assert.strictEqual(dscSection(undefined), undefined);
        assert.strictEqual(dscSection(null), undefined);
        assert.strictEqual(dscSection('dsc'), undefined);
        assert.strictEqual(dscSection([section]), undefined);
    });

    it('takes nothing from pushed settings that are about another server', () => {
        const section = { validation: { enabled: false } };
        assert.deepStrictEqual(pushedDscSection({ dsc: section, yaml: { validate: true } }), section);
        for (const pushed of [{ path: '/x', yaml: { validate: true } }, {}, { dsc: null }, { dsc: 'x' }, null, undefined, []]) {
            assert.strictEqual(pushedDscSection(pushed), undefined, JSON.stringify(pushed));
        }
    });

    it('lays the settings a client sends later over the ones it started with', () => {
        const startup = { path: '/opt/dsc', validation: { enabled: false }, discovery: { useMcp: false, adaptedResources: false } };
        const merged = mergeSections(startup, { validation: { enabled: true }, discovery: { adaptedResources: true }, path: null });
        assert.deepStrictEqual(merged, { path: '/opt/dsc', validation: { enabled: true }, discovery: { useMcp: false, adaptedResources: true } });
        // Nothing is changed in what was passed in.
        assert.strictEqual(startup.validation.enabled, false);

        const settings = settingsFromObject(merged);
        assert.strictEqual(settings.dscPath, '/opt/dsc');
        assert.strictEqual(settings.validate, true);
        assert.strictEqual(settings.useMcp, false);
        assert.strictEqual(settings.adaptedResources, true);

        assert.deepStrictEqual(mergeSections(undefined, { path: 'dsc' }), { path: 'dsc' });
        assert.deepStrictEqual(mergeSections(startup, undefined), startup);
        assert.deepStrictEqual(settingsFromObject(mergeSections(startup, {})), settingsFromObject(startup));
    });

    it('recognises the file names of configuration documents', () => {
        for (const name of ['a.dsc.yaml', 'a.dsc.yml', 'a.dsc.config.yaml', 'a.dsc.config.yml', 'a.dsc.json', 'A.DSC.CONFIG.JSON', '/folder/a.dsc.yaml']) {
            assert.ok(DSC_FILE_PATTERN.test(name), name);
        }
        for (const name of ['a.yaml', 'dsc.yaml', 'a.dsc.resource.json', 'a.dsc.yaml.bak']) {
            assert.ok(!DSC_FILE_PATTERN.test(name), name);
        }
    });

    it('selects the same files for the language server, whatever the case of their name', () => {
        // The patterns only use `**/*` and character classes, which read the same in a regular expression.
        const matchers = documentGlobs().map(({ language, pattern }) => ({
            language,
            pattern: new RegExp(`^${pattern.replace(/\./g, '\\.').replace('**/*', '.*')}$`),
        }));
        const selects = (language: string, name: string): boolean =>
            matchers.some(matcher => matcher.language === language && matcher.pattern.test(name));

        for (const name of ['/f/a.dsc.yaml', '/f/a.dsc.yml', '/f/a.dsc.config.yaml', '/f/A.DSC.CONFIG.YML', '/f/a.Dsc.Yaml']) {
            assert.ok(DSC_FILE_PATTERN.test(name) && selects('yaml', name), name);
            assert.ok(!selects('json', name), name);
        }
        for (const name of ['/f/a.dsc.json', '/f/a.dsc.config.json', '/f/A.DSC.CONFIG.JSON']) {
            assert.ok(DSC_FILE_PATTERN.test(name) && selects('json', name) && selects('jsonc', name), name);
            assert.ok(!selects('yaml', name), name);
        }
        for (const name of ['/f/a.yaml', '/f/dsc.yaml', '/f/a.dsc.resource.json', '/f/a.dsc.yaml.bak', '/f/a.dscxyaml']) {
            assert.ok(!selects('yaml', name) && !selects('json', name), name);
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
