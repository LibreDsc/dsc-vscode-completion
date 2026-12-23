// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import * as assert from 'assert';
import { describe, it } from 'mocha';
import { buildSingleInstanceConfig } from '../src/language/edits';
import { buildModel } from '../src/language/docModel';
import {
    ParameterSpec, describeExpectedInput, missingParameters, parameterSpecs, parametersArgument, parametersRead, readParameterInput, redactParameters,
} from '../src/language/parameterInput';
import { parse } from '../src/language/yamlDoc';
import { SCHEMA_LINE, knowledge } from './helpers';

const DOC = `${SCHEMA_LINE}
parameters:
  environment:
    type: string
    description: Where this runs
    allowedValues: [dev, test, prod]
  apiKey:
    type: secureString
    minLength: 8
  retries:
    type: int
    minValue: 1
    maxValue: 5
  region:
    type: string
    defaultValue: west
  enabled:
    type: bool
  tags:
    type: array
    maxLength: 2
  settings:
    type: object
  unused:
    type: string
variables:
  label: "[concat(parameters('environment'), '-', parameters('region'))]"
resources:
  - name: Show
    type: Microsoft.DSC.Debug/Echo
    properties:
      output: "[parameters('apiKey')]"
  - name: Other
    type: Microsoft.DSC.Debug/Echo
    properties:
      output:
        retries: "[parameters('retries')]"
        enabled: "[parameters('enabled')]"
        tags: "[parameters('tags')]"
        settings: "[parameters('settings')]"
`;

function spec(overrides: Partial<ParameterSpec>): ParameterSpec {
    return { name: 'p', type: 'string', hasDefault: false, ...overrides };
}

function names(specs: ParameterSpec[]): string[] {
    return specs.map(candidate => candidate.name);
}

describe('Parameter input', () => {
    describe('what a document declares', () => {
        it('reads the parameters with their type and what they allow', () => {
            const specs = parameterSpecs(parse(DOC));
            assert.deepStrictEqual(names(specs), ['environment', 'apiKey', 'retries', 'region', 'enabled', 'tags', 'settings', 'unused']);
            assert.deepStrictEqual(specs[0], {
                name: 'environment', type: 'string', description: 'Where this runs', allowedValues: ['dev', 'test', 'prod'],
                minLength: undefined, maxLength: undefined, minValue: undefined, maxValue: undefined, hasDefault: false,
            });
            assert.strictEqual(specs[1].minLength, 8);
            assert.deepStrictEqual([specs[2].minValue, specs[2].maxValue], [1, 5]);
            assert.strictEqual(specs[3].hasDefault, true);
        });

        it('takes a parameter without a known type as text, and an empty default as none', () => {
            const specs = parameterSpecs(parse(`${SCHEMA_LINE}\nparameters:\n  a:\n    defaultValue:\n  b:\n    type: number\n  c:\n    type: bool\n    defaultValue: false\n`));
            assert.deepStrictEqual(specs.map(candidate => [candidate.type, candidate.hasDefault]), [['string', false], ['string', false], ['bool', true]]);
        });

        it('reads JSON documents', () => {
            const json = JSON.stringify({ parameters: { size: { type: 'int', allowedValues: [1, 2, 3] } }, resources: [] });
            assert.deepStrictEqual(parameterSpecs(parse(json, true))[0].allowedValues, [1, 2, 3]);
        });
    });

    describe('what a run has no value for', () => {
        it('lists the parameters that are read, have no default and are not supplied', () => {
            assert.deepStrictEqual(names(missingParameters(parse(DOC))), ['environment', 'apiKey', 'retries', 'enabled', 'tags', 'settings']);
            assert.deepStrictEqual(
                names(missingParameters(parse(DOC), { environment: 'dev', apiKey: 'secret-value', enabled: false, unknown: 1 })),
                ['retries', 'tags', 'settings'],
            );
        });

        it('lists every parameter without a value when a name is worked out by an expression', () => {
            const text = `${SCHEMA_LINE}\nparameters:\n  a:\n    type: string\n  b:\n    type: string\n  which:\n    type: string\n    defaultValue: a\nresources:\n  - name: x\n    type: Microsoft.DSC.Debug/Echo\n    properties:\n      output: "[parameters(parameters('which'))]"\n`;
            assert.strictEqual(parametersRead(parse(text)), undefined);
            assert.deepStrictEqual(names(missingParameters(parse(text))), ['a', 'b']);
        });

        it('does not count what a user-defined function calls its own arguments', () => {
            const text = `${SCHEMA_LINE}
parameters:
  value:
    type: string
functions:
  - namespace: my
    members:
      twice:
        parameters:
          - name: value
            type: string
        output:
          type: string
          value: "[concat(parameters('value'), parameters('value'))]"
resources: []
`;
            assert.deepStrictEqual(names(missingParameters(parse(text))), []);
        });

        it('asks only for what a single instance needs when its state is read on its own', () => {
            const parsed = parse(DOC);
            const model = buildModel(parsed, knowledge());
            const single = buildSingleInstanceConfig(parsed, model.instances[0]);
            assert.ok(single);
            // `apiKey` is read by the instance, `environment` by a variable that dsc works out with it.
            assert.deepStrictEqual(names(missingParameters(parse(single, true))), ['environment', 'apiKey']);
        });
    });

    describe('reading what was typed', () => {
        it('takes text as it is and holds it to the length', () => {
            assert.deepStrictEqual(readParameterInput(spec({}), ''), { value: '' });
            assert.deepStrictEqual(readParameterInput(spec({}), ' 42 '), { value: ' 42 ' });
            const limited = spec({ type: 'secureString', minLength: 3, maxLength: 5 });
            assert.deepStrictEqual(readParameterInput(limited, 'ab'), { error: 'Enter at least 3 characters.' });
            assert.deepStrictEqual(readParameterInput(limited, 'abcdef'), { error: 'Enter no more than 5 characters.' });
            assert.deepStrictEqual(readParameterInput(limited, 'abcd'), { value: 'abcd' });
            // dsc counts the bytes of the text, so `é` is two.
            assert.deepStrictEqual(readParameterInput(spec({ maxLength: 1 }), 'é'), { error: 'Enter no more than 1 character.' });
        });

        it('reads a whole number and holds it to the limits', () => {
            const number = spec({ type: 'int', minValue: 1, maxValue: 5 });
            assert.deepStrictEqual(readParameterInput(number, ' 3 '), { value: 3 });
            assert.deepStrictEqual(readParameterInput(spec({ type: 'int' }), '-12'), { value: -12 });
            assert.deepStrictEqual(readParameterInput(number, '0'), { error: 'Enter 1 or more.' });
            assert.deepStrictEqual(readParameterInput(number, '6'), { error: 'Enter 5 or less.' });
            for (const text of ['', 'three', '1.5', '1e3', '99999999999999999999']) {
                assert.deepStrictEqual(readParameterInput(number, text), { error: 'Enter a whole number.' }, text);
            }
        });

        it('reads true and false', () => {
            assert.deepStrictEqual(readParameterInput(spec({ type: 'bool' }), 'True'), { value: true });
            assert.deepStrictEqual(readParameterInput(spec({ type: 'bool' }), 'false'), { value: false });
            assert.deepStrictEqual(readParameterInput(spec({ type: 'bool' }), 'yes'), { error: 'Enter true or false.' });
        });

        it('reads arrays and objects as JSON', () => {
            const list = spec({ type: 'array', minLength: 1, maxLength: 2 });
            assert.deepStrictEqual(readParameterInput(list, '["a", 2]'), { value: ['a', 2] });
            assert.deepStrictEqual(readParameterInput(list, '[]'), { error: 'Enter at least 1 item.' });
            assert.deepStrictEqual(readParameterInput(list, '[1, 2, 3]'), { error: 'Enter no more than 2 items.' });
            assert.deepStrictEqual(readParameterInput(list, '{"a": 1}'), { error: 'Enter a JSON array, such as ["a", "b"].' });
            assert.deepStrictEqual(readParameterInput(list, 'a, b'), { error: 'Enter a JSON array, such as ["a", "b"].' });

            const object = spec({ type: 'secureObject' });
            assert.deepStrictEqual(readParameterInput(object, '{"user": "me", "nested": {"a": [1]}}'), { value: { user: 'me', nested: { a: [1] } } });
            for (const text of ['', '[1]', '"text"', 'null', '{user: me}']) {
                assert.deepStrictEqual(readParameterInput(object, text), { error: 'Enter a JSON object, such as {"key": "value"}.' }, text);
            }
        });

        it('holds a value to the allowed values', () => {
            assert.deepStrictEqual(readParameterInput(spec({ allowedValues: ['dev', 'prod'] }), 'prod'), { value: 'prod' });
            assert.deepStrictEqual(readParameterInput(spec({ allowedValues: ['dev', 'prod'] }), 'Prod'), { error: 'Enter one of: dev, prod.' });
            assert.deepStrictEqual(readParameterInput(spec({ type: 'int', allowedValues: [1, 2] }), '2'), { value: 2 });
            assert.deepStrictEqual(readParameterInput(spec({ type: 'int', allowedValues: [1, 2] }), '3'), { error: 'Enter one of: 1, 2.' });
        });

        it('says what to enter', () => {
            assert.strictEqual(describeExpectedInput(spec({})), 'Text');
            assert.strictEqual(describeExpectedInput(spec({ minLength: 8 })), 'Text of 8 characters or more');
            assert.strictEqual(describeExpectedInput(spec({ type: 'int', minValue: 1, maxValue: 5 })), 'A whole number from 1 to 5');
            assert.strictEqual(describeExpectedInput(spec({ type: 'int', maxValue: 5 })), 'A whole number of 5 or less');
            assert.strictEqual(describeExpectedInput(spec({ type: 'array' })), 'A JSON array, such as ["a", "b"]');
            assert.strictEqual(describeExpectedInput(spec({ type: 'object' })), 'A JSON object, such as {"key": "value"}');
        });
    });

    describe('what dsc is given', () => {
        it('writes the values the way --parameters takes them', () => {
            assert.strictEqual(
                parametersArgument({ environment: 'dev', retries: 3, tags: ['a'], settings: { a: true } }),
                '{"parameters":{"environment":"dev","retries":3,"tags":["a"],"settings":{"a":true}}}',
            );
        });

        it('wraps values that dsc would take for wrappers', () => {
            // Every entry is an object with a `value`: dsc reads that as { value: ... } around the real values.
            assert.strictEqual(parametersArgument({ payload: { value: 'data' } }), '{"parameters":{"payload":{"value":{"value":"data"}}}}');
            assert.strictEqual(parametersArgument({ payload: { value: 'data' }, name: 'x' }), '{"parameters":{"payload":{"value":"data"},"name":"x"}}');
        });

        it('leaves the values of secure parameters out of what is shown', () => {
            const specs = parameterSpecs(parse(DOC));
            const values = { environment: 'dev', apiKey: 'p@ssw0rd', settings: { a: 1 }, extra: 'kept' };
            assert.deepStrictEqual(redactParameters(specs, values), { environment: 'dev', apiKey: '***', settings: { a: 1 }, extra: 'kept' });
            const secureObject = [spec({ name: 'login', type: 'secureObject' })];
            assert.strictEqual(parametersArgument(redactParameters(secureObject, { login: { password: 'p@ssw0rd' } })), '{"parameters":{"login":"***"}}');
        });
    });
});
