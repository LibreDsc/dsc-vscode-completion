// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import * as assert from 'assert';
import { describe, it } from 'mocha';
import { EvaluationPlan, EvaluationRequest, describeValue, explainFailure, planEvaluation, resolvedValue } from '../src/language/evaluation';
import { parse } from '../src/language/yamlDoc';
import { SCHEMA_LINE } from './helpers';

const DOC = `${SCHEMA_LINE}
parameters:
  environment:
    type: string
    defaultValue: dev
  required:
    type: string
  password:
    type: secureString
    defaultValue: hunter2
variables:
  greeting: "[concat('hello ', variables('siteName'))]"
  siteName: "[concat('web-', parameters('environment'))]"
  broken: "[envvar('NOPE')]"
  login: "[concat('pw=', parameters('password'))]"
  region: west
functions:
  - namespace: My
    members:
      greet:
        output:
          type: string
          value: hi
resources:
  - name: group
    type: Microsoft.DSC/Group
    properties:
      variables:
        siteName: nested
      resources: []
`;

type PlanOptions = Partial<EvaluationRequest> & { values?: Record<string, unknown>; text?: string };

function plan(expression: string, options: PlanOptions = {}): EvaluationPlan {
    const { values, text, ...request } = options;
    return planEvaluation(parse(text ?? DOC), { expression, scope: [], ...request }, values);
}

function run(result: EvaluationPlan): { config: Record<string, any>; parameters?: Record<string, any> } {
    assert.strictEqual(result.kind, 'run', `Expected a run but got: ${JSON.stringify(result)}`);
    const { config, parameters } = result as EvaluationPlan & { kind: 'run' };
    return { config: JSON.parse(config), parameters: parameters ? JSON.parse(parameters) : undefined };
}

function reason(result: EvaluationPlan): string {
    assert.strictEqual(result.kind, 'unknown', `Expected no value but got: ${JSON.stringify(result)}`);
    return (result as EvaluationPlan & { kind: 'unknown' }).reason;
}

describe('Expression values', () => {
    describe('planEvaluation', () => {
        it('gives dsc the expression with only what it reads, in the order of the document', () => {
            const { config, parameters } = run(plan("[variables('greeting')]"));
            assert.deepStrictEqual(config.resources, [
                { name: 'value', type: 'Microsoft.DSC.Debug/Echo', properties: { output: "[variables('greeting')]" } },
            ]);
            // `greeting` reads `siteName`, which reads `environment`. dsc wants variables in declared order.
            assert.deepStrictEqual(Object.keys(config.variables), ['greeting', 'siteName']);
            assert.deepStrictEqual(config.parameters, { environment: { type: 'string', defaultValue: 'dev' } });
            assert.strictEqual(config.functions, undefined);
            assert.strictEqual(parameters, undefined);
        });

        it('leaves parameters and variables out when the expression reads none', () => {
            const { config } = run(plan("[My.greet(add(1, 2))]"));
            assert.strictEqual(config.parameters, undefined);
            assert.strictEqual(config.variables, undefined);
            assert.strictEqual(config.functions[0].namespace, 'My');
        });

        it('passes on the values of a parameters file for the parameters that are read', () => {
            const values = { environment: 'prod', required: 'yes', password: 'from-file', other: 1 };
            // Each value is wrapped, so that an object with a `value` of its own is not taken for a wrapper.
            assert.deepStrictEqual(run(plan("[variables('siteName')]", { values })).parameters, { parameters: { environment: { value: 'prod' } } });
            assert.deepStrictEqual(run(plan("[parameters('required')]", { values: { required: { value: 'data' } } })).parameters, {
                parameters: { required: { value: { value: 'data' } } },
            });
        });

        it('never asks for an expression that reads a secure parameter', () => {
            const values = { password: 'from-file' };
            for (const expression of ["[parameters('password')]", "[variables('login')]", "[length(variables('login'))]"]) {
                assert.match(reason(plan(expression, { values })), /hidden, because `password` is a secure parameter/);
            }
            // Which parameter is read is worked out here, so it could be the secure one.
            assert.match(reason(plan("[parameters(variables('region'))]")), /hidden, because it could read the secure parameter `password`/);
        });

        it('recognises a secure parameter whose type is written as a YAML alias', () => {
            const text = `${SCHEMA_LINE}
metadata:
  secret: &secretType secureString
parameters:
  password:
    type: *secretType
    defaultValue: hunter2
resources: []
`;
            assert.match(reason(plan("[parameters('password')]", { text })), /hidden, because `password` is a secure parameter/);
        });

        it('hides what is worked out inside the definition of a secure parameter or output', () => {
            const text = `${SCHEMA_LINE}
parameters:
  token:
    type: secureString
    defaultValue: "[concat('secret-', 'value')]"
resources: []
outputs:
  key:
    type: secureObject
    value: "[createObject('k', 'v')]"
  plain:
    type: string
    value: "[concat('a', 'b')]"
`;
            assert.match(reason(plan("[concat('secret-', 'value')]", { text, owner: { kind: 'parameter', name: 'token' } })), /hidden, because it is part of the secure parameter `token`/);
            assert.match(reason(plan("[createObject('k', 'v')]", { text, owner: { kind: 'output', name: 'key' } })), /hidden, because it is part of the secure output `key`/);
            run(plan("[concat('a', 'b')]", { text, owner: { kind: 'output', name: 'plain' } }));
        });

        it('does not follow the default of a parameter that a parameters file sets', () => {
            const text = `${SCHEMA_LINE}
parameters:
  password:
    type: secureString
    defaultValue: hunter2
  message:
    type: string
    defaultValue: "[parameters('password')]"
resources: []
`;
            assert.match(reason(plan("[parameters('message')]", { text })), /hidden/);
            const { config, parameters } = run(plan("[parameters('message')]", { text, values: { message: 'hi' } }));
            assert.deepStrictEqual(Object.keys(config.parameters), ['message']);
            assert.deepStrictEqual(parameters, { parameters: { message: { value: 'hi' } } });
        });

        it('follows what every variable reads when the name of the variable is worked out', () => {
            const text = `${SCHEMA_LINE}
variables:
  target: "[My.greet()]"
  loop: "[copyIndex()]"
functions:
  - namespace: My
    members:
      greet:
        output:
          type: string
          value: hi
resources: []
`;
            assert.match(reason(plan("[variables(concat('tar', 'get'))]", { text })), /copy loop/);
            const { config } = run(plan("[variables(concat('tar', 'get'))]", { text: text.replace('  loop: "[copyIndex()]"\n', '') }));
            assert.strictEqual(config.functions[0].namespace, 'My');
        });

        it('says why a value is not known before the document runs', () => {
            assert.match(reason(plan("[parameters('required')]")), /Parameter `required` has no default value/);
            assert.match(reason(plan("[format('{0}', copyIndex())]")), /copy loop/);
            assert.match(reason(plan("[mul(lambdaVariables('x'), 2)]")), /lambda/);
            run(plan("[map(createArray(1), lambda('x', mul(lambdaVariables('x'), 2)))]"));
        });

        it('adds nothing for a definition that is the value already, a lambda, or what the document does not define', () => {
            assert.deepStrictEqual(plan("[variables('region')]", { defined: { kind: 'variable', name: 'region' } }), { kind: 'none' });
            assert.deepStrictEqual(plan("[parameters('environment')]", { defined: { kind: 'parameter', name: 'environment' } }), { kind: 'none' });
            assert.deepStrictEqual(plan("[lambda('x', 1)]"), { kind: 'none' });
            assert.deepStrictEqual(plan("[variables('missing')]"), { kind: 'none' });
            assert.deepStrictEqual(plan("[concat('a',]"), { kind: 'none' });
            // Not the value already: a variable that is worked out, and a parameter that a parameters file sets.
            run(plan("[variables('siteName')]", { defined: { kind: 'variable', name: 'siteName' } }));
            run(plan("[parameters('environment')]", { defined: { kind: 'parameter', name: 'environment' }, values: { environment: 'prod' } }));
        });

        it('reads the parameters and variables of a nested document, and gives it no parameters file', () => {
            const nested = plan("[variables('siteName')]", { scope: ['resources', 0, 'properties'], values: { environment: 'prod' } });
            const { config, parameters } = run(nested);
            assert.deepStrictEqual(config.variables, { siteName: 'nested' });
            assert.strictEqual(config.parameters, undefined);
            assert.strictEqual(parameters, undefined);
        });
    });

    it('finds the value in the document dsc resolved', () => {
        const resolved = (properties: unknown) => ({ resources: [{ name: 'value', properties }] });
        assert.deepStrictEqual(resolvedValue(resolved({ output: 'web-dev' })), { found: true, value: 'web-dev' });
        assert.deepStrictEqual(resolvedValue(resolved({ output: null })), { found: true, value: null });
        assert.deepStrictEqual(resolvedValue(resolved({})), { found: false });
        assert.deepStrictEqual(resolvedValue('nonsense'), { found: false });
        // dsc wraps a secure value. It should never get this far; if it does, it is not shown or kept.
        assert.deepStrictEqual(resolvedValue(resolved({ output: { secureString: 'hunter2' } })), { found: true, secure: true });
        assert.deepStrictEqual(resolvedValue(resolved({ output: ['a', { inner: { secureObject: { k: 'v' } } }] })), { found: true, secure: true });
        assert.deepStrictEqual(resolvedValue(resolved({ output: { secureString: 'x', other: 1 } })), { found: true, value: { secureString: 'x', other: 1 } });
    });

    it('shows a short value on the line and a long one in a block', () => {
        assert.strictEqual(describeValue('web-dev'), 'Value: `"web-dev"`');
        assert.strictEqual(describeValue([1, 'a', null]), 'Value: `[1,"a",null]`');
        assert.strictEqual(describeValue({ text: 'a'.repeat(80) }), `Value:\n\n\`\`\`json\n{\n  "text": "${'a'.repeat(80)}"\n}\n\`\`\``);
        // Backticks in the value must not end the code span or the block.
        assert.strictEqual(describeValue('a ``` b'), 'Value:\n\n````json\n"a ``` b"\n````');
        const long = describeValue(Array.from({ length: 100 }, (_item, index) => `item ${index}`));
        assert.ok(long.includes('"item 28"') && !long.includes('"item 29"') && long.includes('… 72 more lines'));
    });

    it('explains why dsc gave no value', () => {
        assert.strictEqual(
            explainFailure("Validation: Failed to resolve resource 'value': Parser: Function 'envvar' requires runtime information and cannot be used during configuration resolution."),
            'only known when the document runs. `envvar()` needs the computer it runs on.',
        );
        assert.strictEqual(
            explainFailure("Parameter input failure: Parser: Variable 'a' does not exist or has not been initialized yet"),
            "dsc could not work it out. Variable 'a' does not exist or has not been initialized yet",
        );
        assert.strictEqual(explainFailure('Parser: Unable to parse statement root: [a*b]'), 'dsc could not work it out. Unable to parse statement root: \\[a\\*b\\]');
    });
});
