// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import * as assert from 'assert';
import { describe, it } from 'mocha';
import { buildModel } from '../src/language/docModel';
import { buildPropertiesEdit, buildSingleInstanceConfig, writableState } from '../src/language/edits';
import { buildResultView, flattenResults } from '../src/language/results';
import { parse } from '../src/language/yamlDoc';
import { SCHEMA_LINE, applyEdits, knowledge, registrySchema } from './helpers';

function editProperties(text: string, index: number, properties: Record<string, unknown>, isJson = false): string {
    const parsed = parse(text, isJson);
    const instance = buildModel(parsed, knowledge()).instances[index];
    const edit = buildPropertiesEdit(parsed, instance, properties);
    assert.ok(edit, 'Expected an edit');
    return applyEdits(text, [edit]);
}

describe('Edits', () => {
    describe('buildPropertiesEdit', () => {
        const state = { keyPath: 'HKCU\\Software\\Example', valueData: { DWord: 1 }, _exist: true };

        it('replaces an existing properties block', () => {
            const text = `${SCHEMA_LINE}\nresources:\n  - name: reg\n    type: Microsoft.Windows/Registry\n    properties:\n      keyPath: old\n      valueName: gone\n  - name: next\n    type: Microsoft.DSC.Debug/Echo\n`;
            assert.strictEqual(
                editProperties(text, 0, state),
                `${SCHEMA_LINE}\nresources:\n  - name: reg\n    type: Microsoft.Windows/Registry\n    properties:\n      keyPath: HKCU\\Software\\Example\n      valueData:\n        DWord: 1\n      _exist: true\n  - name: next\n    type: Microsoft.DSC.Debug/Echo\n`,
            );
        });

        it('adds a properties block when there is none', () => {
            const text = `${SCHEMA_LINE}\nresources:\n  - name: reg\n    type: Microsoft.Windows/Registry\n  - name: next\n    type: Microsoft.DSC.Debug/Echo\n`;
            assert.strictEqual(
                editProperties(text, 0, { keyPath: 'HKCU' }),
                `${SCHEMA_LINE}\nresources:\n  - name: reg\n    type: Microsoft.Windows/Registry\n    properties:\n      keyPath: HKCU\n  - name: next\n    type: Microsoft.DSC.Debug/Echo\n`,
            );
        });

        it('fills an empty properties key', () => {
            const text = `${SCHEMA_LINE}\nresources:\n  - name: reg\n    type: Microsoft.Windows/Registry\n    properties:\n`;
            assert.strictEqual(
                editProperties(text, 0, { keyPath: 'HKCU' }),
                `${SCHEMA_LINE}\nresources:\n  - name: reg\n    type: Microsoft.Windows/Registry\n    properties:\n      keyPath: HKCU\n`,
            );
        });

        it('keeps CRLF line endings', () => {
            const text = `${SCHEMA_LINE}\r\nresources:\r\n  - name: reg\r\n    type: Microsoft.Windows/Registry\r\n    properties:\r\n      keyPath: old\r\n`;
            const result = editProperties(text, 0, { keyPath: 'new', valueName: 'v' });
            assert.ok(result.endsWith('    properties:\r\n      keyPath: new\r\n      valueName: v\r\n'));
            assert.ok(!/[^\r]\n/.test(result));
        });

        it('edits instances that start on the dash line', () => {
            const text = `${SCHEMA_LINE}\nresources:\n- type: Microsoft.Windows/Registry\n  name: reg\n  properties:\n    keyPath: old\n`;
            assert.ok(editProperties(text, 0, { keyPath: 'new' }).endsWith('  properties:\n    keyPath: new\n'));
        });

        it('rewrites properties in JSON documents', () => {
            const text = '{\n  "resources": [\n    {\n      "name": "reg",\n      "type": "Microsoft.Windows/Registry",\n      "properties": { "keyPath": "old" }\n    }\n  ]\n}\n';
            const result = editProperties(text, 0, { keyPath: 'new' }, true);
            assert.deepStrictEqual(JSON.parse(result).resources[0].properties, { keyPath: 'new' });
        });
    });

    describe('buildSingleInstanceConfig', () => {
        it('keeps what the instance may need and drops dependsOn', () => {
            const text = `${SCHEMA_LINE}\nparameters:\n  p:\n    type: string\nvariables:\n  v: 1\nresources:\n  - name: a\n    type: Microsoft.DSC.Debug/Echo\n    properties:\n      output: a\n  - name: b\n    type: Microsoft.DSC.Debug/Echo\n    dependsOn:\n      - "[resourceId('Microsoft.DSC.Debug/Echo', 'a')]"\n    properties:\n      output: "[parameters('p')]"\n`;
            const parsed = parse(text);
            const instance = buildModel(parsed, knowledge()).instances[1];
            const config = JSON.parse(buildSingleInstanceConfig(parsed, instance)!);
            assert.deepStrictEqual(Object.keys(config), ['$schema', 'parameters', 'variables', 'resources']);
            assert.deepStrictEqual(config.resources, [{ name: 'b', type: 'Microsoft.DSC.Debug/Echo', properties: { output: "[parameters('p')]" } }]);
        });
    });

    describe('writableState', () => {
        it('drops read-only and result-only properties', () => {
            const state = { keyPath: 'HKCU', valueName: null, _exist: true, _metadata: { whatIf: [] }, _inDesiredState: true, $id: 'x' };
            assert.deepStrictEqual(writableState(state, registrySchema), { keyPath: 'HKCU', valueName: null, _exist: true });
        });

        it('keeps everything that is not a result property when there is no schema', () => {
            assert.deepStrictEqual(writableState({ Name: 'x', _inDesiredState: false }, undefined), { Name: 'x' });
        });
    });
});

describe('Results', () => {
    const testOutput = {
        metadata: {},
        hadErrors: false,
        messages: [],
        results: [
            {
                name: 'reg',
                type: 'Microsoft.Windows/Registry',
                result: {
                    desiredState: { keyPath: 'HKCU\\X', valueName: 'a' },
                    actualState: { keyPath: 'HKCU\\X', valueName: 'b', valueData: { String: 'x' } },
                    inDesiredState: false,
                    differingProperties: ['valueName'],
                },
            },
            {
                name: 'group',
                type: 'Microsoft.DSC/Group',
                result: [
                    {
                        name: 'inner',
                        type: 'Microsoft.DSC.Debug/Echo',
                        result: { desiredState: { output: 1 }, actualState: { output: 1 }, inDesiredState: true, differingProperties: [] },
                    },
                ],
            },
        ],
    };

    it('flattens group results', () => {
        assert.deepStrictEqual(flattenResults(testOutput.results).map(item => item.label), ['reg', 'group / inner']);
    });

    it('compares desired and actual state for test', () => {
        const view = buildResultView('test', testOutput, 'example.dsc.yaml');
        assert.strictEqual(view.summary, '1 of 2 instances is not in the desired state.');
        assert.strictEqual(view.attention, 1);
        assert.ok(view.left?.content.includes('valueName: a'));
        assert.ok(view.right.content.includes('valueName: b'));
        assert.ok(!view.right.content.includes('valueData'), 'properties the document does not set are left out');
        assert.ok(view.right.content.includes('# reg (Microsoft.Windows/Registry) — NOT in the desired state: valueName'));
        assert.ok(view.right.content.includes('# group / inner (Microsoft.DSC.Debug/Echo) — in the desired state'));
    });

    it('compares before and after for set and what-if', () => {
        const output = {
            hadErrors: false,
            messages: [],
            results: [
                { name: 'a', type: 'T/A', result: { beforeState: { v: 1 }, afterState: { v: 2 }, changedProperties: ['v'] } },
                { name: 'b', type: 'T/B', result: { beforeState: { v: 1 }, afterState: { v: 1 }, changedProperties: [] } },
            ],
        };
        const set = buildResultView('set', output, 'x');
        assert.strictEqual(set.summary, '1 of 2 instances changed.');
        assert.strictEqual(set.left?.title, 'Before');
        const whatIf = buildResultView('whatIf', output, 'x');
        assert.strictEqual(whatIf.summary, '1 of 2 instances would change.');
        assert.ok(whatIf.right.content.includes('would change: v'));
    });

    it('shows the current state for get', () => {
        const view = buildResultView('get', { results: [{ name: 'a', type: 'T/A', result: { actualState: { v: 1 } } }], messages: [], hadErrors: false }, 'x');
        assert.strictEqual(view.left, undefined);
        assert.ok(view.right.content.includes('a:\n  v: 1'));
        assert.strictEqual(view.summary, 'Read the current state of 1 instance.');
    });

    it('returns the exported configuration', () => {
        const view = buildResultView('export', { result: { $schema: 'x', resources: [{ name: 'a', type: 'T/A' }] }, messages: [], hadErrors: false }, 'x');
        assert.ok(view.right.content.startsWith('$schema: x\nresources:'));
        assert.strictEqual(view.summary, 'Exported 1 resource instance.');
    });

    it('returns the resolved configuration in the format of the document', () => {
        // What `dsc config resolve` prints: the document itself, not a list of results.
        const output = {
            $schema: 'x',
            contentVersion: null,
            resources: [
                { type: 'T/A', name: 'Site 0', properties: { output: 'web-dev' } },
                { type: 'T/A', name: 'Site 1', properties: { output: 'web-dev' } },
            ],
        };
        const yaml = buildResultView('resolve', output, 'x');
        assert.strictEqual(yaml.summary, 'Resolved to 2 resource instances.');
        assert.strictEqual(yaml.left, undefined);
        assert.strictEqual(yaml.right.language, 'yaml');
        assert.ok(yaml.right.content.includes('  - type: T/A\n    name: Site 1\n    properties:\n      output: web-dev\n'));
        const json = buildResultView('resolve', output, 'x', true);
        assert.strictEqual(json.right.language, 'json');
        assert.deepStrictEqual(JSON.parse(json.right.content), output);
    });

    it('falls back to the raw result for output it does not recognise', () => {
        const view = buildResultView('whatIf', { results: [{ name: 'a', type: 'T/A', result: { whatIf: ['would do x'] } }], hadErrors: true, messages: [{ name: 'a', type: 'T/A', message: 'boom', level: 'error' }] }, 'x');
        assert.strictEqual(view.left, undefined);
        assert.ok(view.right.content.includes('would do x'));
        assert.strictEqual(view.hadErrors, true);
        assert.deepStrictEqual(view.messages, ['[error] a (T/A): boom']);
    });
});
