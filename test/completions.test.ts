// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import * as assert from 'assert';
import { describe, it } from 'mocha';
import { CompletionSpec, getCompletions, yamlScalar } from '../src/language/completions';
import { SCHEMA_LINE, applyEdits, cursor, knowledge } from './helpers';

function complete(marked: string, options: { isJson?: boolean; explicit?: boolean; trigger?: string } = {}): { text: string; items: CompletionSpec[] } {
    const { text, offset } = cursor(marked);
    const request = { text, offset, isJson: options.isJson ?? false, explicit: options.explicit ?? !options.trigger, triggerCharacter: options.trigger };
    const items = getCompletions(request, knowledge());
    return { text, items };
}

function labels(items: CompletionSpec[]): string[] {
    return items.map(item => item.label);
}

function find(items: CompletionSpec[], label: string): CompletionSpec {
    const item = items.find(candidate => candidate.label === label);
    assert.ok(item, `Expected a completion labelled '${label}' in: ${labels(items).join(', ')}`);
    return item;
}

const HEAD = `${SCHEMA_LINE}\nresources:\n`;

describe('Completions', () => {
    describe('document structure', () => {
        it('offers a document skeleton and the top-level keys in an empty document', () => {
            const { items } = complete('|');
            const skeleton = find(items, 'DSC configuration document');
            assert.ok(skeleton.insertText.includes('\\$schema: https://aka.ms/dsc/schemas/v3/bundled/config/document.json'));
            assert.ok(skeleton.insertText.includes('resources:'));
            assert.ok(labels(items).includes('$schema'));
            assert.ok(labels(items).includes('parameters'));
        });

        it('leaves out top-level keys that are already present', () => {
            const { items } = complete(`${HEAD}  - name: a\n    type: Microsoft.DSC.Debug/Echo\n|`);
            assert.ok(!labels(items).includes('$schema'));
            assert.ok(!labels(items).includes('resources'));
            assert.ok(labels(items).includes('variables'));
            assert.ok(!labels(items).includes('DSC configuration document'));
        });

        it('inserts object-valued keys with an indented block', () => {
            const { items } = complete(`${HEAD}  - name: a\n    type: Microsoft.DSC.Debug/Echo\n|`);
            assert.strictEqual(find(items, 'parameters').insertText, 'parameters:\n  $0');
        });

        it('offers instance keys and a snippet for a new resource instance', () => {
            const { items } = complete(`${HEAD}  - |`);
            const snippet = find(items, 'resource instance');
            assert.strictEqual(snippet.insertText, 'name: ${1:name}\n  type: $0');
            assert.strictEqual(snippet.retrigger, true);
            assert.deepStrictEqual(labels(items).slice(1, 4), ['name', 'type', 'properties']);
        });

        it('offers the remaining instance keys next to existing ones', () => {
            const { items } = complete(`${HEAD}  - name: a\n    type: Microsoft.DSC.Debug/Echo\n    |`);
            assert.ok(!labels(items).includes('name'));
            assert.ok(!labels(items).includes('type'));
            assert.ok(labels(items).includes('dependsOn'));
            assert.ok(labels(items).includes('directives'));
            assert.strictEqual(find(items, 'properties').insertText, 'properties:\n  $0');
        });

        it('offers enum values for document-level settings', () => {
            const { items } = complete(`${SCHEMA_LINE}\ndirectives:\n  securityContext: |\nresources: []`, { explicit: false });
            assert.deepStrictEqual(labels(items), ['current', 'elevated', 'restricted']);
        });

        it('offers the parameter data types', () => {
            const { items } = complete(`${SCHEMA_LINE}\nparameters:\n  size:\n    type: |\nresources: []`);
            assert.ok(labels(items).includes('secureString'));
            assert.ok(labels(items).includes('int'));
        });

        it('offers the allowed values of a parameter for its default, in the order they are listed', () => {
            const parameter = (rest: string): string => `${SCHEMA_LINE}\nparameters:\n  environment:\n    type: string\n${rest}\nresources: []`;
            const listed = '    allowedValues: [test, prod, dev]';
            assert.deepStrictEqual(labels(complete(parameter(`${listed}\n    defaultValue: |`)).items), ['test', 'prod', 'dev']);
            // Typing the space after the colon opens the list, and the list may come after the default.
            assert.deepStrictEqual(labels(complete(parameter(`${listed}\n    defaultValue: |`), { trigger: ' ' }).items), ['test', 'prod', 'dev']);
            assert.deepStrictEqual(labels(complete(parameter(`    defaultValue: |\n${listed}`)).items), ['test', 'prod', 'dev']);
            // Without allowed values there is nothing to offer, as before.
            assert.deepStrictEqual(complete(parameter('    defaultValue: |'), { trigger: ' ' }).items, []);
        });

        it('writes an allowed value the way the default needs it', () => {
            const text = (list: string, typed: string): string => `${SCHEMA_LINE}\nparameters:\n  p:\n    type: string\n    allowedValues: ${list}\n    defaultValue: ${typed}\nresources: []`;
            // Text that YAML would read as something else is quoted; a whole number stays a number.
            const { items } = complete(text('["yes", "1", plain, 2, 2.5, true, {a: 1}, plain]', '|'));
            assert.deepStrictEqual(items.map(item => item.insertText), ['"yes"', '"1"', 'plain', '2']);
            assert.strictEqual(find(complete(text("[\"it's\"]", "'|'")).items, "it's").insertText, "it''s");

            // The same text as a string and as a number are two values; the string is shown the way it is written.
            const both = complete(text('["1", 1, "1", 1]', '|')).items;
            assert.deepStrictEqual(both.map(item => [item.label, item.insertText]), [['"1"', '"1"'], ['1', '1']]);
            assert.strictEqual(both[0].filterText, '1');

            // A number is not text: picking it inside quotes that were typed replaces the quotes too.
            for (const typed of ['"|"', "'|'", '"|']) {
                const quoted = complete(text('[dev, 3]', typed));
                const number = find(quoted.items, '3');
                assert.strictEqual(applyEdits(quoted.text, [{ ...number.replace, newText: number.insertText }]).split('\n')[5], '    defaultValue: 3');
                assert.strictEqual(number.filterText, `${typed[0]}3`);
                const word = find(quoted.items, 'dev');
                assert.strictEqual(quoted.text.slice(word.replace.start, word.replace.end), '');
            }

            const json = (typed: string): string => `{ "parameters": { "p": { "type": "string", "allowedValues": ["dev", 3], "defaultValue": ${typed} } }, "resources": [] }`;
            assert.deepStrictEqual(complete(json('|'), { isJson: true }).items.map(item => item.insertText), ['"dev"', '3']);
            assert.strictEqual(find(complete(json('"|"'), { isJson: true }).items, 'dev').insertText, 'dev');
            const inQuotes = complete(json('"|"'), { isJson: true });
            const three = find(inQuotes.items, '3');
            assert.ok(applyEdits(inQuotes.text, [{ ...three.replace, newText: three.insertText }]).includes('"defaultValue": 3 }'));
        });

        it('offers allowed values for the parameters of a group, and not for other things named parameters', () => {
            const nested = (type: string, key: string): string => `${HEAD}  - name: a\n    type: ${type}\n    properties:\n      ${key}:\n        p:\n          allowedValues: [dev, prod]\n          defaultValue: |`;
            assert.deepStrictEqual(labels(complete(nested('Microsoft.DSC/Group', 'parameters')).items), ['dev', 'prod']);
            assert.deepStrictEqual(complete(nested('Microsoft.DSC.Debug/Echo', 'parameters')).items, []);
            assert.deepStrictEqual(complete(nested('Microsoft.DSC/Group', 'variables')).items, []);
        });

        it('offers directive keys inside an instance', () => {
            const { items } = complete(`${HEAD}  - name: a\n    type: PSDesiredStateConfiguration/Environment\n    directives:\n      |`);
            assert.deepStrictEqual(labels(items).sort(), ['requireAdapter', 'reuseResource', 'securityContext']);
        });
    });

    describe('resource types', () => {
        it('lists resources with a snippet that adds name and properties', () => {
            const { text, items } = complete(`${HEAD}  - type: |`);
            const registry = find(items, 'Microsoft.Windows/Registry');
            assert.strictEqual(
                registry.insertText,
                'Microsoft.Windows/Registry\n  name: $1\n  properties:\n    keyPath: $2\n    valueName: $3\n    valueData: $4\n    _exist: ${5|true,false|}$0',
            );
            assert.strictEqual(text.slice(registry.replace.start, registry.replace.end), '');
            const required = find(items, 'Microsoft.Windows/Registry [required only]');
            assert.strictEqual(required.insertText, 'Microsoft.Windows/Registry\n  name: $1\n  properties:\n    keyPath: $2$0');
        });

        it('does not add name or properties that already exist', () => {
            const { items } = complete(`${HEAD}  - name: reg\n    type: |\n    properties:\n      keyPath: HKCU`);
            assert.strictEqual(find(items, 'Microsoft.Windows/Registry').insertText, 'Microsoft.Windows/Registry$0');
            assert.ok(!labels(items).includes('Microsoft.Windows/Registry [required only]'));
        });

        it('uses choices for enum properties and keeps properties named name', () => {
            const { items } = complete(`${HEAD}  - name: svc\n    type: |`);
            const service = find(items, 'Microsoft.Windows/Service [required only]');
            assert.strictEqual(service.insertText, 'Microsoft.Windows/Service\nproperties:\n  name: $1$0');
            const full = find(items, 'Microsoft.Windows/Service');
            assert.ok(full.insertText.includes('startType: ${2|Automatic,Manual,Disabled|}'));
            assert.ok(!full.insertText.includes('pid'), 'read-only properties are not inserted');
        });

        it('adds the space YAML needs when the cursor is right behind the colon', () => {
            const { items } = complete(`${HEAD}  - name: a\n    type:|`);
            assert.ok(find(items, 'Microsoft.Windows/Registry').insertText.startsWith(' Microsoft.Windows/Registry\n'));
            const service = `${HEAD}  - name: svc\n    type: Microsoft.Windows/Service\n    properties:\n      startType:|`;
            assert.strictEqual(find(complete(service).items, 'Manual').insertText, ' Manual');
        });

        it('replaces the text typed so far', () => {
            const { text, items } = complete(`${HEAD}  - name: a\n    type: Microsoft.Win|`);
            const item = find(items, 'Microsoft.Windows/Service');
            assert.strictEqual(text.slice(item.replace.start, item.replace.end), 'Microsoft.Win');
        });

        it('includes groups and adapted resources, and sorts adapters last', () => {
            const { items } = complete(`${HEAD}  - name: a\n    type: |`);
            assert.ok(labels(items).includes('Microsoft.DSC/Group'));
            const adapted = find(items, 'PSDesiredStateConfiguration/Environment');
            assert.ok(adapted.documentation?.includes('Adapter: Microsoft.Adapter/PowerShell'));
            assert.ok(find(items, 'Microsoft.Adapter/PowerShell').sortText! > adapted.sortText!);
            assert.strictEqual(find(items, 'Old/Thing').deprecated, true);
        });

        it('inserts only the type name inside quotes', () => {
            const { items } = complete(`${HEAD}  - name: a\n    type: "Micro|"`);
            assert.strictEqual(find(items, 'Microsoft.Windows/Registry').insertText, 'Microsoft.Windows/Registry');
        });

        it('offers adapters for requireAdapter, preferring the one the resource needs', () => {
            const { items } = complete(`${HEAD}  - name: a\n    type: PSDesiredStateConfiguration/Environment\n    directives:\n      requireAdapter: |`);
            assert.deepStrictEqual(labels(items).sort(), ['Microsoft.Adapter/PowerShell', 'Microsoft.DSC/PowerShell']);
            assert.strictEqual(find(items, 'Microsoft.Adapter/PowerShell').preselect, true);
        });
    });

    describe('resource properties', () => {
        const instance = `${HEAD}  - name: reg\n    type: Microsoft.Windows/Registry\n    properties:\n`;

        it('lists writable properties, required first', () => {
            const { items } = complete(`${instance}      |`);
            assert.deepStrictEqual(labels(items), ['keyPath', 'valueData', 'valueName', '_exist']);
            assert.ok(find(items, 'keyPath').sortText! < find(items, 'valueName').sortText!);
            assert.strictEqual(find(items, 'keyPath').insertText, 'keyPath: ');
            assert.ok(find(items, 'keyPath').documentation?.includes('**Required**'));
        });

        it('leaves out properties that are already set', () => {
            const { items } = complete(`${instance}      keyPath: HKCU\\Software\n      |`);
            assert.deepStrictEqual(labels(items), ['valueData', 'valueName', '_exist']);
        });

        it('completes nested object properties from oneOf branches', () => {
            const { items } = complete(`${instance}      keyPath: HKCU\n      valueData:\n        |`);
            assert.deepStrictEqual(labels(items).sort(), ['DWord', 'MultiString', 'String']);
            assert.strictEqual(find(items, 'MultiString').insertText, 'MultiString:\n  - $0');
        });

        it('completes properties of objects inside arrays', () => {
            const { items } = complete(`${HEAD}  - name: fw\n    type: Microsoft.Windows/FirewallRuleList\n    properties:\n      rules:\n        - name: ssh\n          |`);
            assert.deepStrictEqual(labels(items).sort(), ['direction', 'enabled']);
            assert.strictEqual(find(items, 'direction').insertText, 'direction: ${1|Inbound,Outbound|}');
        });

        it('completes the first property of a new array item', () => {
            const { items } = complete(`${HEAD}  - name: fw\n    type: Microsoft.Windows/FirewallRuleList\n    properties:\n      rules:\n        - |`);
            assert.deepStrictEqual(labels(items).sort(), ['direction', 'enabled', 'name']);
        });

        it('offers enum and boolean values', () => {
            const service = `${HEAD}  - name: svc\n    type: Microsoft.Windows/Service\n    properties:\n`;
            assert.deepStrictEqual(labels(complete(`${service}      startType: |`, { explicit: false }).items), ['Automatic', 'Manual', 'Disabled']);
            assert.deepStrictEqual(labels(complete(`${service}      delayed: |`, { explicit: false }).items), ['true', 'false']);
        });

        it('only shows placeholders when suggestions are requested explicitly', () => {
            const service = `${HEAD}  - name: svc\n    type: Microsoft.Windows/Service\n    properties:\n`;
            assert.deepStrictEqual(labels(complete(`${service}      name: |`, { explicit: false }).items), []);
            assert.deepStrictEqual(labels(complete(`${service}      name: |`, { explicit: true }).items), ['<string>']);
            assert.deepStrictEqual(labels(complete(`${service}      retries: |`, { explicit: true }).items), ['<number>']);
        });

        it('does not offer placeholders once a value is being typed', () => {
            const service = `${HEAD}  - name: svc\n    type: Microsoft.Windows/Service\n    properties:\n`;
            assert.deepStrictEqual(labels(complete(`${service}      name: st|`).items), []);
            assert.deepStrictEqual(labels(complete(`${service}      startType: Ma|`).items), ['Automatic', 'Manual', 'Disabled']);
        });

        it('matches the resource type without regard to case', () => {
            const { items } = complete(`${HEAD}  - name: reg\n    type: microsoft.windows/registry\n    properties:\n      |`);
            assert.ok(labels(items).includes('keyPath'));
        });

        it('offers nothing for a resource without a schema', () => {
            const { items } = complete(`${HEAD}  - name: g\n    type: Unknown/Resource\n    properties:\n      |`);
            assert.deepStrictEqual(items, []);
        });

        it('completes instances nested in a group', () => {
            const group = `${HEAD}  - name: g\n    type: Microsoft.DSC/Group\n    properties:\n      resources:\n        - name: reg\n          type: Microsoft.Windows/Registry\n          properties:\n            |`;
            assert.ok(labels(complete(group).items).includes('keyPath'));
            const nestedType = `${HEAD}  - name: g\n    type: Microsoft.DSC/Group\n    properties:\n      resources:\n        - name: reg\n          type: |`;
            assert.ok(labels(complete(nestedType).items).includes('Microsoft.Windows/Registry'));
        });
    });

    describe('trigger characters', () => {
        const instance = `${HEAD}  - name: reg\n    type: Microsoft.Windows/Registry\n    properties:\n`;

        it('a space opens the list after a key and after a dash', () => {
            assert.ok(labels(complete(`${HEAD}  - name: a\n    type: |`, { trigger: ' ' }).items).includes('Microsoft.Windows/Registry'));
            assert.ok(labels(complete(`${HEAD}  - |`, { trigger: ' ' }).items).includes('type'));
        });

        it('a space does not open the list while indenting or typing', () => {
            assert.deepStrictEqual(complete(`${instance}      |`, { trigger: ' ' }).items, []);
            assert.deepStrictEqual(complete(`${instance}      keyPath: some |`, { trigger: ' ' }).items, []);
        });

        it('expression punctuation only counts inside expressions', () => {
            assert.deepStrictEqual(complete(`${instance}      keyPath: a,|`, { trigger: ',' }).items, []);
            assert.deepStrictEqual(complete(`${instance}      keyPath: HKCU.|`, { trigger: '.' }).items, []);
            assert.ok(labels(complete(`${instance}      keyPath: "[concat('a',|"`, { trigger: ',' }).items).includes('concat'));
            assert.ok(labels(complete(`${instance}      keyPath: "[concat(|"`, { trigger: '(' }).items).includes('toLower'));
        });
    });

    describe('dependsOn', () => {
        const doc = `${HEAD}  - name: first\n    type: Microsoft.DSC.Debug/Echo\n  - name: second\n    type: Microsoft.Windows/Service\n    dependsOn:\n`;

        it('offers a resourceId expression for the other instances', () => {
            const { items } = complete(`${doc}      - |`);
            assert.deepStrictEqual(labels(items), ["resourceId('Microsoft.DSC.Debug/Echo', 'first')"]);
            assert.strictEqual(items[0].insertText, `"[resourceId('Microsoft.DSC.Debug/Echo', 'first')]"`);
        });

        it('replaces a quote that was already typed', () => {
            const { text, items } = complete(`${doc}      - "|"`);
            assert.strictEqual(text.slice(items[0].replace.start, items[0].replace.end), '""');
        });
    });

    describe('expressions', () => {
        const doc = `${SCHEMA_LINE}\nparameters:\n  prefix:\n    type: string\n    defaultValue: dev\nvariables:\n  region: west\nresources:\n  - name: one\n    type: Microsoft.DSC.Debug/Echo\n    properties:\n`;

        it('offers functions after the opening bracket', () => {
            const { items } = complete(`${doc}      output: "[|"`);
            const concat = find(items, 'concat');
            assert.strictEqual(concat.insertText, 'concat($1)$0');
            assert.ok(concat.documentation?.includes('Concatenates'));
            assert.strictEqual(find(items, 'parameters').insertText, "parameters('$1')$0");
            assert.strictEqual(find(items, 'utcNow').insertText, 'utcNow($1)$0');
            assert.strictEqual(find(items, 'true').insertText, 'true()');
        });

        it('offers functions as arguments', () => {
            const { text, items } = complete(`${doc}      output: "[concat('a', toL|)]"`);
            const item = find(items, 'toLower');
            assert.strictEqual(text.slice(item.replace.start, item.replace.end), 'toL');
        });

        it('does not add parentheses that are already there', () => {
            const { items } = complete(`${doc}      output: "[conc|('a', 'b')]"`);
            const concat = find(items, 'concat');
            assert.strictEqual(concat.insertText, 'concat');
            assert.strictEqual(concat.isSnippet, false);
        });

        it('offers parameter and variable names', () => {
            assert.deepStrictEqual(labels(complete(`${doc}      output: "[parameters('|')]"`).items), ['prefix']);
            assert.deepStrictEqual(labels(complete(`${doc}      output: "[concat(variables('re|'))]"`).items), ['region']);
        });

        it('offers instance types and names for resourceId', () => {
            const text = `${doc}      output: hi\n  - name: two\n    type: Microsoft.DSC.Debug/Echo\n    properties:\n      output: `;
            assert.deepStrictEqual(labels(complete(`${text}"[reference(resourceId('|"`).items), ['Microsoft.DSC.Debug/Echo']);
            assert.deepStrictEqual(labels(complete(`${text}"[reference(resourceId('Microsoft.DSC.Debug/Echo', '|"`).items), ['one', 'two']);
        });

        it('offers user-defined functions', () => {
            const text = `${SCHEMA_LINE}\nfunctions:\n  - namespace: Contoso\n    members:\n      greet:\n        parameters:\n          - name: who\n            type: string\n        output:\n          type: string\n          value: "[concat('hi ', parameters('who'))]"\nresources:\n  - name: one\n    type: Microsoft.DSC.Debug/Echo\n    properties:\n      output: "[|"`;
            const greet = find(complete(text).items, 'Contoso.greet');
            assert.strictEqual(greet.detail, 'Contoso.greet( <who> )');
        });

        it('doubles quotes inside single-quoted YAML strings', () => {
            const { items } = complete(`${doc}      output: '[|'`);
            assert.strictEqual(find(items, 'parameters').insertText, "parameters(''$1'')$0");
        });

        it('offers the properties of the resource a reference() reads', () => {
            const text = `${HEAD}  - name: svc\n    type: Microsoft.Windows/Service\n  - name: fw\n    type: Microsoft.Windows/FirewallRuleList\n  - name: grp\n    type: Microsoft.DSC/Group\n  - name: one\n    type: Microsoft.DSC.Debug/Echo\n    properties:\n      output: `;
            const service = complete(`${text}"[reference(resourceId('Microsoft.Windows/Service', 'svc')).|"`, { trigger: '.' });
            // Read-only properties are part of the state, so they are offered here.
            assert.deepStrictEqual(labels(service.items), ['delayed', 'dependencies', 'name', 'pid', 'retries', 'startType', 'status']);
            assert.strictEqual(find(service.items, 'startType').insertText, 'startType');

            const replaced = complete(`${text}"[reference(resourceId('Microsoft.Windows/Service', 'svc')).sta|tus]"`);
            const status = find(replaced.items, 'status');
            assert.strictEqual(replaced.text.slice(status.replace.start, status.replace.end), 'status');

            const nested = complete(`${text}"[reference(resourceId('Microsoft.Windows/FirewallRuleList', 'fw')).rules[0].|"`);
            assert.deepStrictEqual(labels(nested.items), ['direction', 'enabled', 'name']);

            // A group returns the results of its nested instances, not a state its schema describes.
            assert.deepStrictEqual(complete(`${text}"[reference(resourceId('Microsoft.DSC/Group', 'grp')).|"`).items, []);
        });
    });

    describe('JSON documents', () => {
        it('completes property names inside quotes', () => {
            const { items } = complete('{ "resources": [ { "name": "r", "type": "Microsoft.Windows/Registry", "properties": { "|" } } ] }', { isJson: true });
            assert.strictEqual(find(items, 'keyPath').insertText, 'keyPath');
        });

        it('completes property names with their value when no quote was typed', () => {
            const { items } = complete('{ "resources": [ { "name": "r", "type": "Microsoft.Windows/Service", "properties": { | } } ] }', { isJson: true });
            assert.strictEqual(find(items, 'name').insertText, '"name": "$0"');
            assert.strictEqual(find(items, 'startType').insertText, '"startType": ${1|"Automatic","Manual","Disabled"|}');
        });

        it('completes resource types', () => {
            const { items } = complete('{ "resources": [ { "name": "r", "type": "|" } ] }', { isJson: true });
            assert.strictEqual(find(items, 'Microsoft.Windows/Registry').insertText, 'Microsoft.Windows/Registry');
        });

        it('completes functions in expression strings', () => {
            const { items } = complete('{ "variables": { "x": "[conc|" }, "resources": [] }', { isJson: true });
            assert.ok(labels(items).includes('concat'));
        });
    });

    describe('yamlScalar', () => {
        it('quotes only what YAML would misread', () => {
            assert.strictEqual(yamlScalar('Automatic'), 'Automatic');
            assert.strictEqual(yamlScalar('true'), '"true"');
            assert.strictEqual(yamlScalar('123'), '"123"');
            assert.strictEqual(yamlScalar('[x]'), '"[x]"');
            assert.strictEqual(yamlScalar('a: b'), '"a: b"');
            assert.strictEqual(yamlScalar(true), 'true');
            assert.strictEqual(yamlScalar(5), '5');
        });
    });
});
