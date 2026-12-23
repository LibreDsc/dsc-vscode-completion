// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import * as assert from 'assert';
import { describe, it } from 'mocha';
import { DiagnosticSpec, IncludeFileChecker, validate } from '../src/language/diagnostics';
import { SecurityHost } from '../src/language/securityContext';
import { parse } from '../src/language/yamlDoc';
import { ExpressionParseResult } from '../src/types';
import { KnowledgeOptions, SCHEMA_LINE, applyEdits, defaultResources, knowledge, resource } from './helpers';

function check(
    text: string,
    options: KnowledgeOptions & {
        isJson?: boolean;
        parsedExpressions?: ReadonlyMap<string, ExpressionParseResult>;
        includeChecker?: IncludeFileChecker;
        host?: SecurityHost;
    } = {},
): DiagnosticSpec[] {
    return validate(parse(text, options.isJson ?? false), knowledge(options), options.parsedExpressions, options.includeChecker, options.host);
}

function codes(diagnostics: DiagnosticSpec[]): string[] {
    return diagnostics.map(diagnostic => diagnostic.code);
}

function only(diagnostics: DiagnosticSpec[]): DiagnosticSpec {
    assert.strictEqual(diagnostics.length, 1, `Expected one diagnostic but got: ${JSON.stringify(diagnostics.map(d => d.message))}`);
    return diagnostics[0];
}

function fixed(text: string, diagnostic: DiagnosticSpec): string {
    assert.ok(diagnostic.fixes && diagnostic.fixes.length > 0, 'Expected the diagnostic to offer a fix');
    return applyEdits(text, diagnostic.fixes[0].edits);
}

const HEAD = `${SCHEMA_LINE}\nresources:\n`;

describe('Diagnostics', () => {
    it('accepts a valid document', () => {
        const text = `${SCHEMA_LINE}
parameters:
  prefix:
    type: string
    defaultValue: dev
variables:
  region: west
resources:
  - name: reg
    type: Microsoft.Windows/Registry
    properties:
      keyPath: HKCU\\Software\\Example
      valueName: "[concat(parameters('prefix'), '-', variables('region'))]"
      valueData:
        String: hello
      _exist: true
  - name: svc
    type: Microsoft.Windows/Service
    dependsOn:
      - "[resourceId('Microsoft.Windows/Registry', 'reg')]"
    properties:
      name: Spooler
      startType: Manual
      delayed: "[equals(parameters('prefix'), 'dev')]"
`;
        assert.deepStrictEqual(check(text), []);
    });

    describe('document structure', () => {
        it('reports a missing $schema and offers to add it', () => {
            const text = 'resources:\n  - name: a\n    type: Microsoft.DSC.Debug/Echo\n    properties:\n      output: hi\n';
            const diagnostic = only(check(text));
            assert.strictEqual(diagnostic.code, 'missingProperty');
            assert.strictEqual(diagnostic.severity, 'error');
            assert.ok(fixed(text, diagnostic).startsWith(`${SCHEMA_LINE}\nresources:`));
        });

        it('reports unknown top-level keys with a suggestion', () => {
            const text = `${SCHEMA_LINE}\nparameter:\n  x:\n    type: string\nresources: []\n`;
            const diagnostic = only(check(text));
            assert.strictEqual(diagnostic.code, 'unknownProperty');
            assert.match(diagnostic.message, /Did you mean 'parameters'/);
            assert.strictEqual(text.slice(diagnostic.start, diagnostic.end), 'parameter');
            assert.ok(fixed(text, diagnostic).includes('\nparameters:\n'));
        });

        it('reports instances without a type or name', () => {
            const diagnostic = only(check(`${HEAD}  - name: a\n    properties:\n      output: hi\n`));
            assert.strictEqual(diagnostic.code, 'missingProperty');
            assert.match(diagnostic.message, /'type'/);
        });

        it('reports unknown instance keys', () => {
            const diagnostic = only(check(`${HEAD}  - name: a\n    type: Microsoft.DSC.Debug/Echo\n    dependson: []\n    properties:\n      output: hi\n`));
            assert.match(diagnostic.message, /Did you mean 'dependsOn'/);
        });

        it('reports invalid values for document settings', () => {
            const diagnostic = only(check(`${SCHEMA_LINE}\ndirectives:\n  securityContext: admin\nresources: []\n`));
            assert.strictEqual(diagnostic.code, 'enum');
            assert.match(diagnostic.message, /'current', 'elevated', 'restricted'/);
        });

        it('says nothing about documents that are not a mapping yet', () => {
            assert.deepStrictEqual(check(''), []);
            assert.deepStrictEqual(check('just text'), []);
        });
    });

    describe('resource instances', () => {
        it('reports unknown resource types with a suggestion', () => {
            const text = `${HEAD}  - name: reg\n    type: Microsoft.Windows/Registy\n    properties:\n      keyPath: HKCU\n`;
            const diagnostic = only(check(text));
            assert.strictEqual(diagnostic.code, 'unknownResource');
            assert.strictEqual(text.slice(diagnostic.start, diagnostic.end), 'Microsoft.Windows/Registy');
            assert.ok(fixed(text, diagnostic).includes('type: Microsoft.Windows/Registry\n'));
        });

        it('does not judge resource types before discovery has finished', () => {
            const text = `${HEAD}  - name: x\n    type: Some/Resource\n`;
            assert.deepStrictEqual(check(text, { ready: false }), []);
            assert.deepStrictEqual(check(text, { resources: [] }), []);
        });

        it('reports unknown properties, including wrong casing', () => {
            const text = `${HEAD}  - name: reg\n    type: Microsoft.Windows/Registry\n    properties:\n      keypath: HKCU\n`;
            // The required keyPath is "missing" too, but one diagnostic with a fix says it all.
            const unknown = only(check(text));
            assert.strictEqual(unknown.code, 'unknownProperty');
            assert.match(unknown.message, /Property 'keypath' is not defined by Microsoft.Windows\/Registry. Did you mean 'keyPath'/);
            assert.deepStrictEqual(check(fixed(text, unknown)), []);
        });

        it('reports missing required properties and can add them', () => {
            const text = `${HEAD}  - name: reg\n    type: Microsoft.Windows/Registry\n    properties:\n      valueName: x\n`;
            const diagnostic = only(check(text));
            assert.strictEqual(diagnostic.code, 'missingProperty');
            assert.strictEqual(diagnostic.severity, 'warning');
            assert.strictEqual(text.slice(diagnostic.start, diagnostic.end), 'properties');
            assert.ok(fixed(text, diagnostic).includes('      valueName: x\n      keyPath: \n'));
        });

        it('reports required properties when properties is missing entirely', () => {
            const text = `${HEAD}  - name: reg\n    type: Microsoft.Windows/Registry\n`;
            const diagnostic = only(check(text));
            assert.match(diagnostic.message, /requires the property 'keyPath'/);
            assert.ok(fixed(text, diagnostic).includes('    type: Microsoft.Windows/Registry\n    properties:\n      keyPath: \n'));
        });

        it('reports values outside an enum and suggests the closest one', () => {
            const text = `${HEAD}  - name: svc\n    type: Microsoft.Windows/Service\n    properties:\n      name: Spooler\n      startType: manual\n`;
            const diagnostic = only(check(text));
            assert.strictEqual(diagnostic.code, 'enum');
            assert.ok(fixed(text, diagnostic).includes('startType: Manual\n'));
        });

        it('reports type mismatches and offers to quote numbers', () => {
            const text = `${HEAD}  - name: svc\n    type: Microsoft.Windows/Service\n    properties:\n      name: 123\n      retries: many\n`;
            const diagnostics = check(text);
            assert.deepStrictEqual(codes(diagnostics), ['type', 'type']);
            assert.match(diagnostics[0].message, /Expected string for 'name' but found integer/);
            assert.ok(fixed(text, diagnostics[0]).includes('name: "123"\n'));
            assert.match(diagnostics[1].message, /Expected integer for 'retries' but found string/);
        });

        it('does not judge expressions or empty values', () => {
            const text = `${HEAD}  - name: svc\n    type: Microsoft.Windows/Service\n    properties:\n      name: Spooler\n      retries: "[int('3')]"\n      startType:\n`;
            assert.deepStrictEqual(check(text), []);
        });

        it('validates nested objects against the matching branch', () => {
            const good = `${HEAD}  - name: reg\n    type: Microsoft.Windows/Registry\n    properties:\n      keyPath: HKCU\n      valueData:\n        DWord: 5\n`;
            assert.deepStrictEqual(check(good), []);
            const bad = `${HEAD}  - name: reg\n    type: Microsoft.Windows/Registry\n    properties:\n      keyPath: HKCU\n      valueData:\n        Dword: 5\n`;
            const diagnostic = only(check(bad));
            assert.match(diagnostic.message, /Did you mean 'DWord'/);
        });

        it('validates objects inside arrays', () => {
            const text = `${HEAD}  - name: fw\n    type: Microsoft.Windows/FirewallRuleList\n    properties:\n      rules:\n        - name: ssh\n          direction: In\n        - direction: Inbound\n`;
            assert.deepStrictEqual(codes(check(text)), ['enum', 'missingProperty']);
        });

        it('reports duplicate instances of the same type and name', () => {
            const text = `${HEAD}  - name: a\n    type: Microsoft.DSC.Debug/Echo\n    properties:\n      output: 1\n  - name: a\n    type: microsoft.dsc.debug/echo\n    properties:\n      output: 2\n`;
            const diagnostic = only(check(text));
            assert.strictEqual(diagnostic.code, 'duplicateInstance');
        });

        it('marks deprecated resources', () => {
            const diagnostic = only(check(`${HEAD}  - name: a\n    type: Old/Thing\n`));
            assert.strictEqual(diagnostic.code, 'deprecatedResource');
            assert.strictEqual(diagnostic.severity, 'hint');
            assert.strictEqual(diagnostic.deprecated, true);
        });

        it('validates instances nested in a group', () => {
            const text = `${HEAD}  - name: g\n    type: Microsoft.DSC/Group\n    properties:\n      resources:\n        - name: reg\n          type: Microsoft.Windows/Registry\n          properties:\n            keyPath: HKCU\n            bogus: 1\n`;
            const diagnostic = only(check(text));
            assert.strictEqual(text.slice(diagnostic.start, diagnostic.end), 'bogus');
        });

        it('does not validate properties of adapted resources as closed objects', () => {
            const text = `${HEAD}  - name: env\n    type: PSDesiredStateConfiguration/Environment\n    properties:\n      Name: PATH\n      Ensure: Present\n`;
            assert.deepStrictEqual(check(text), []);
        });
    });

    describe('expressions', () => {
        // The first instance reads the parameter and the variable, so that they are not reported as unused.
        const doc = `${SCHEMA_LINE}\nparameters:\n  prefix:\n    type: string\nvariables:\n  region: west\nresources:\n  - name: uses\n    type: Microsoft.DSC.Debug/Echo\n    properties:\n      output: "[concat(parameters('prefix'), variables('region'))]"\n  - name: one\n    type: Microsoft.DSC.Debug/Echo\n    properties:\n      output: `;

        it('reports unknown functions on the function name', () => {
            const text = `${doc}"[concatt('a', 'b')]"\n`;
            const diagnostic = only(check(text));
            assert.strictEqual(diagnostic.code, 'unknownFunction');
            assert.strictEqual(text.slice(diagnostic.start, diagnostic.end), 'concatt');
            assert.ok(fixed(text, diagnostic).includes(`"[concat('a', 'b')]"`));
        });

        it('reports wrong casing of function names', () => {
            const diagnostic = only(check(`${doc}"[resourceid('a/b', 'c')]"\n`));
            assert.match(diagnostic.message, /Did you mean 'resourceId'/);
        });

        it('reports the wrong number of arguments', () => {
            assert.match(only(check(`${doc}"[concat('a')]"\n`)).message, /'concat' expects at least 2 arguments but got 1/);
            assert.match(only(check(`${doc}"[toLower('a', 'b')]"\n`)).message, /expects 1 argument but got 2/);
            assert.match(only(check(`${doc}"[true(1)]"\n`)).message, /expects no arguments/);
        });

        it('reports undefined parameters and variables', () => {
            const text = `${doc}"[concat(parameters('prefx'), variables('zone'))]"\n`;
            const diagnostics = check(text);
            assert.deepStrictEqual(codes(diagnostics), ['unknownParameter', 'unknownVariable']);
            assert.strictEqual(text.slice(diagnostics[0].start, diagnostics[0].end), "'prefx'");
            assert.ok(fixed(text, diagnostics[0]).includes("parameters('prefix')"));
        });

        it('reports resourceId calls that match no instance', () => {
            const text = `${doc}hi\n  - name: two\n    type: Microsoft.DSC.Debug/Echo\n    dependsOn:\n      - "[resourceId('Microsoft.DSC.Debug/Echo', 'on')]"\n    properties:\n      output: hi\n`;
            const diagnostic = only(check(text));
            assert.strictEqual(diagnostic.code, 'unknownInstance');
            assert.ok(fixed(text, diagnostic).includes("resourceId('Microsoft.DSC.Debug/Echo', 'one')"));
        });

        it('reports syntax errors', () => {
            const diagnostic = only(check(`${doc}"[concat('a', 'b'"\n`));
            assert.strictEqual(diagnostic.code, 'expression');
        });

        it('maps ranges through escapes in single-quoted YAML strings', () => {
            const text = `${doc}'[concat(''a'', nope(''b''))]'\n`;
            const diagnostic = only(check(text));
            assert.strictEqual(text.slice(diagnostic.start, diagnostic.end), 'nope');
        });

        it('spots expressions that are missing their quotes', () => {
            const text = `${doc}[concat('a', parameters('prefix'))]\n`;
            const diagnostics = check(text).filter(d => d.code === 'unquotedExpression');
            assert.strictEqual(diagnostics.length, 1);
            assert.strictEqual(text.slice(diagnostics[0].start, diagnostics[0].end), "[concat('a', parameters('prefix'))]");
            const repaired = fixed(text, diagnostics[0]);
            assert.ok(repaired.includes(`output: "[concat('a', parameters('prefix'))]"`));
            assert.deepStrictEqual(check(repaired), []);
            // Ordinary lists are left alone.
            assert.deepStrictEqual(check(`${doc}[one, two]\n`), []);
            // Where a string is expected, the missing quotes are the one thing reported.
            const typed = `${SCHEMA_LINE}\nresources:\n  - name: svc\n    type: Microsoft.Windows/Service\n    properties:\n      name: [toLower('Spooler')]\n`;
            assert.deepStrictEqual(codes(check(typed)), ['unquotedExpression']);
        });

        it('leaves escaped brackets and metadata alone', () => {
            assert.deepStrictEqual(check(`${doc}"[[not an expression]"\n`), []);
            assert.deepStrictEqual(check(`${SCHEMA_LINE}\nmetadata:\n  note: "[draft]"\nresources: []\n`), []);
        });

        it('accepts user-defined functions and their own parameters', () => {
            const text = `${SCHEMA_LINE}\nfunctions:\n  - namespace: Contoso\n    members:\n      greet:\n        parameters:\n          - name: who\n            type: string\n        output:\n          type: string\n          value: "[concat('hi ', parameters('who'))]"\nresources:\n  - name: one\n    type: Microsoft.DSC.Debug/Echo\n    properties:\n      output: "[Contoso.greet('you')]"\n`;
            assert.deepStrictEqual(check(text), []);
            const diagnostic = only(check(text.replace('Contoso.greet(', 'Contoso.great(')));
            assert.match(diagnostic.message, /Unknown user-defined function 'Contoso.great'/);
            const wrongKind = only(check(text.replace("Contoso.greet('you')", 'Contoso.greet(1)')));
            assert.match(wrongKind.message, /'Contoso.greet' expects string for argument 1 but got number/);
        });

        it('reports arguments of a kind the function does not accept', () => {
            const text = `${doc}"[concat('port-', 8080)]"\n`;
            const diagnostic = only(check(text));
            assert.strictEqual(diagnostic.code, 'argumentType');
            assert.strictEqual(text.slice(diagnostic.start, diagnostic.end), '8080');
            assert.match(diagnostic.message, /'concat' expects string \| array for argument 2 but got number\./);
            const repaired = fixed(text, diagnostic);
            assert.ok(repaired.includes(`"[concat('port-', string(8080))]"`));
            assert.deepStrictEqual(check(repaired), []);
        });

        it('knows the kind of parameters, variables and computed results', () => {
            assert.match(only(check(`${doc}"[add(parameters('prefix'), 1)]"\n`)).message, /but got string \(parameter 'prefix'\)/);
            assert.match(only(check(`${doc}"[add(variables('region'), 1)]"\n`)).message, /but got string \(variable 'region'\)/);
            assert.match(only(check(`${doc}"[concat('n-', add(1, 2))]"\n`)).message, /but got number \(returned by 'add'\)/);
        });

        it('does not judge values that are only known when dsc runs', () => {
            // `first` hands through whatever the array holds, and a property of a result can be anything.
            assert.deepStrictEqual(check(`${doc}"[not(first(createArray(true)))]"\n`), []);
            assert.deepStrictEqual(check(`${doc}"[add(createObject('a', 1).a, 1)]"\n`), []);
        });

        it('skips function checks when the function list is unknown', () => {
            assert.deepStrictEqual(check(`${doc}"[somethingNew('a')]"\n`, { functions: [] }), []);
        });

        it('uses server-parsed AST and errors when available', () => {
            const expr = "[add(2147483648, parameters('missing'))]";
            const serverMap = new Map<string, ExpressionParseResult>([
                [
                    expr,
                    {
                        isExpression: true,
                        valid: false,
                        ast: {
                            kind: 'call',
                            namespace: null,
                            name: 'add',
                            nameSpan: { start: 1, end: 4 },
                            start: 1,
                            end: 39,
                            args: [
                                { kind: 'error', message: 'Invalid argument integer', start: 5, end: 15 },
                                {
                                    kind: 'call',
                                    namespace: null,
                                    name: 'parameters',
                                    nameSpan: { start: 17, end: 27 },
                                    start: 17,
                                    end: 38,
                                    args: [{ kind: 'string', value: 'missing', start: 28, end: 37 }],
                                },
                            ],
                        },
                        errors: [{ message: "Invalid 32-bit integer '2147483648'.", code: 'invalid_number', start: 5, end: 15 }],
                    },
                ],
            ]);
            const diagnostics = check(`${doc}"${expr}"\n`, { parsedExpressions: serverMap });
            assert.deepStrictEqual(codes(diagnostics), ['expression', 'unknownParameter']);
            assert.match(diagnostics[0].message, /2147483648/);
        });
    });

    describe('references', () => {
        const service = `  - name: svc\n    type: Microsoft.Windows/Service\n    properties:\n      name: Spooler\n`;
        const registry = (extra = ''): string => `  - name: reg\n    type: Microsoft.Windows/Registry\n${extra}    properties:\n      keyPath: HKCU\\Software\n`;
        const echo = (output: string, extra = ''): string => `  - name: echo\n    type: Microsoft.DSC.Debug/Echo\n${extra}    properties:\n      output: ${output}\n`;
        const id = (type: string, name: string): string => `"[resourceId('Microsoft.Windows/${type}', '${name}')]"`;
        const read = (member: string): string => `"[reference(resourceId('Microsoft.Windows/Service', 'svc')).${member}]"`;
        const dependsOnService = `    dependsOn:\n      - ${id('Service', 'svc')}\n`;

        it('reports properties the referenced resource does not define', () => {
            assert.deepStrictEqual(check(`${HEAD}${service}${echo(read('pid'), dependsOnService)}`), []);
            const text = `${HEAD}${service}${echo(read('startTyp'), dependsOnService)}`;
            const diagnostic = only(check(text));
            assert.strictEqual(diagnostic.code, 'unknownMember');
            assert.strictEqual(text.slice(diagnostic.start, diagnostic.end), 'startTyp');
            assert.ok(fixed(text, diagnostic).includes(').startType]"'));
            // dsc looks properties up by their exact name.
            assert.match(only(check(text.replace('startTyp]', 'Status]'))).message, /not defined by Microsoft.Windows\/Service. Did you mean 'status'/);
        });

        it('follows indexes and nested properties', () => {
            const rules = (member: string): string =>
                `${HEAD}  - name: fw\n    type: Microsoft.Windows/FirewallRuleList\n${echo(`"[reference(resourceId('Microsoft.Windows/FirewallRuleList', 'fw')).rules[0].${member}]"`, `    dependsOn:\n      - ${id('FirewallRuleList', 'fw')}\n`)}`;
            assert.deepStrictEqual(check(rules('direction')), []);
            assert.strictEqual(only(check(rules('directon'))).code, 'unknownMember');
        });

        it('reports a reference to an instance that is not a dependency', () => {
            const text = `${HEAD}${echo(read('status'))}${service}`;
            const diagnostic = only(check(text));
            assert.strictEqual(diagnostic.code, 'referenceWithoutDependsOn');
            assert.strictEqual(diagnostic.severity, 'warning');
            assert.strictEqual(text.slice(diagnostic.start, diagnostic.end), "reference(resourceId('Microsoft.Windows/Service', 'svc'))");
            const repaired = fixed(text, diagnostic);
            assert.ok(repaired.includes(`    type: Microsoft.DSC.Debug/Echo\n${dependsOnService}    properties:\n`));
            assert.deepStrictEqual(check(repaired), []);
            // Declared above, the reference works for now; that is worth a note, not a warning.
            assert.strictEqual(only(check(`${HEAD}${service}${echo(read('status'))}`)).severity, 'information');
        });

        it('adds to a dependsOn list that is already there', () => {
            const block = `${HEAD}${registry()}${service}${echo(read('status'), `    dependsOn:\n      - ${id('Registry', 'reg')}\n`)}`;
            const repairedBlock = fixed(block, only(check(block)));
            assert.ok(repairedBlock.includes(`    dependsOn:\n      - ${id('Registry', 'reg')}\n      - ${id('Service', 'svc')}\n    properties:\n`));
            assert.deepStrictEqual(check(repairedBlock), []);

            const flow = `${HEAD}${registry()}${service}${echo(read('status'), `    dependsOn: [${id('Registry', 'reg')}]\n`)}`;
            const repairedFlow = fixed(flow, only(check(flow)));
            assert.ok(repairedFlow.includes(`    dependsOn: [${id('Registry', 'reg')}, ${id('Service', 'svc')}]\n`));
            assert.deepStrictEqual(check(repairedFlow), []);
        });

        it('accepts a dependency of a dependency', () => {
            const text = `${HEAD}${echo(read('status'), `    dependsOn:\n      - ${id('Registry', 'reg')}\n`)}${registry(dependsOnService)}${service}`;
            assert.deepStrictEqual(check(text), []);
        });

        it('adds dependsOn to JSON documents', () => {
            const text = JSON.stringify({
                $schema: 'https://aka.ms/dsc/schemas/v3/bundled/config/document.json',
                resources: [
                    { name: 'echo', type: 'Microsoft.DSC.Debug/Echo', properties: { output: "[reference(resourceId('Microsoft.Windows/Service', 'svc')).status]" } },
                    { name: 'svc', type: 'Microsoft.Windows/Service', properties: { name: 'Spooler' } },
                ],
            }, null, 2);
            const repaired = fixed(text, only(check(text, { isJson: true })));
            assert.deepStrictEqual(JSON.parse(repaired).resources[0].dependsOn, ["[resourceId('Microsoft.Windows/Service', 'svc')]"]);
            assert.deepStrictEqual(check(repaired, { isJson: true }), []);
        });
    });

    describe('unused parameters and variables', () => {
        const unused = (diagnostics: DiagnosticSpec[]): string[] =>
            diagnostics.filter(diagnostic => diagnostic.code === 'unusedParameter' || diagnostic.code === 'unusedVariable').map(diagnostic => diagnostic.message);

        it('marks a parameter and a variable that nothing reads, and removes them', () => {
            const text = `${SCHEMA_LINE}
parameters:
  environment:
    type: string
    defaultValue: dev
  instanceCount:               # never used
    type: int
    defaultValue: 2
variables:
  unusedRegion: westeurope     # never used
resources:
  - name: Show
    type: Microsoft.DSC.Debug/Echo
    properties:
      output: "[parameters('environment')]"
`;
            const diagnostics = check(text);
            assert.deepStrictEqual(codes(diagnostics), ['unusedParameter', 'unusedVariable']);
            const [parameter, variable] = diagnostics;
            assert.strictEqual(parameter.message, "Parameter 'instanceCount' is never used.");
            assert.strictEqual(variable.message, "Variable 'unusedRegion' is never used.");
            // Faded, not underlined; and it is the whole definition that fades.
            assert.deepStrictEqual([parameter.severity, parameter.unnecessary], ['hint', true]);
            assert.strictEqual(text.slice(parameter.start, parameter.end), 'instanceCount:               # never used\n    type: int\n    defaultValue: 2');
            assert.strictEqual(text.slice(variable.start, variable.end), 'unusedRegion: westeurope');

            const withoutParameter = fixed(text, parameter);
            assert.ok(withoutParameter.includes('    defaultValue: dev\nvariables:\n  unusedRegion'));
            // The only variable takes the section with it, which would be left empty.
            const clean = fixed(withoutParameter, only(check(withoutParameter)));
            assert.ok(clean.includes('    defaultValue: dev\nresources:\n'));
            assert.deepStrictEqual(check(clean), []);
        });

        it('counts what expressions read anywhere but in a user-defined function', () => {
            const text = `${SCHEMA_LINE}
parameters:
  who:
    type: string
    defaultValue: you
  size:
    type: int
    defaultValue: "[variables('base')]"
variables:
  base: 1
  label: "[concat('n-', string(parameters('size')))]"
functions:
  - namespace: My
    members:
      greet:
        parameters:
          - name: who
            type: string
        output:
          type: string
          value: "[concat('hi ', parameters('who'))]"
resources: []
outputs:
  text:
    type: string
    value: "[variables('label')]"
`;
            // `who` is only read inside the function, where it is the function's own parameter.
            assert.deepStrictEqual(unused(check(text)), ["Parameter 'who' is never used."]);
        });

        it('reports nothing when the name that is read is worked out or still being typed', () => {
            const doc = (expression: string): string =>
                `${SCHEMA_LINE}\nparameters:\n  a:\n    type: string\n    defaultValue: x\nvariables:\n  b: y\nresources:\n  - name: one\n    type: Microsoft.DSC.Debug/Echo\n    properties:\n      output: "${expression}"\n`;
            assert.deepStrictEqual(unused(check(doc("[concat('a', 'b')]"))), ["Parameter 'a' is never used.", "Variable 'b' is never used."]);
            // Any parameter could be the one that is read.
            assert.deepStrictEqual(unused(check(doc("[parameters(variables('b'))]"))), []);
            // The name of the variable isn't finished, so the variables are not judged yet.
            assert.deepStrictEqual(unused(check(doc("[concat(variables('"))), ["Parameter 'a' is never used."]);
        });

        it('removes an entry from JSON and flow mappings with one comma, and the last line of a document', () => {
            const json = JSON.stringify({
                $schema: 'https://aka.ms/dsc/schemas/v3/bundled/config/document.json',
                parameters: {
                    first: { type: 'string', defaultValue: 'a' },
                    used: { type: 'string', defaultValue: 'b' },
                    last: { type: 'int', defaultValue: 1 },
                },
                resources: [{ name: 'one', type: 'Microsoft.DSC.Debug/Echo', properties: { output: "[parameters('used')]" } }],
            }, null, 2);
            const diagnostics = check(json, { isJson: true });
            assert.deepStrictEqual(codes(diagnostics), ['unusedParameter', 'unusedParameter']);
            assert.deepStrictEqual(Object.keys(JSON.parse(fixed(json, diagnostics[0])).parameters), ['used', 'last']);
            assert.deepStrictEqual(Object.keys(JSON.parse(fixed(json, diagnostics[1])).parameters), ['first', 'used']);
            // The lines that stay keep their indentation.
            assert.ok(fixed(json, diagnostics[0]).includes('"parameters": {\n    "used": {'));

            const flow = `${SCHEMA_LINE}\nvariables: { only: 1 }\nresources: []\n`;
            assert.strictEqual(fixed(flow, only(check(flow))), `${SCHEMA_LINE}\nvariables: {  }\nresources: []\n`);

            const tail = `${SCHEMA_LINE}\nresources:\n  - name: one\n    type: Microsoft.DSC.Debug/Echo\n    properties:\n      output: "[variables('a')]"\nvariables:\n  a: 1\n  b: 2`;
            assert.strictEqual(fixed(tail, only(check(tail))), tail.slice(0, -'\n  b: 2'.length));
        });

        it('takes the comma behind the only entry of a flow mapping along', () => {
            for (const entry of ['only: 1,', 'only: 1 ,', 'only: { a: 1 },']) {
                const text = `${SCHEMA_LINE}\nvariables: { ${entry} }\nresources: []\n`;
                const repaired = fixed(text, only(check(text)));
                assert.strictEqual(repaired, `${SCHEMA_LINE}\nvariables: {  }\nresources: []\n`);
                assert.deepStrictEqual(parse(repaired).doc.errors, []);
            }
            // With more entries the comma that is left still has an entry in front of it.
            const more = `${SCHEMA_LINE}\nvariables: { a: 1, b: 2, }\nresources: []\n`;
            assert.deepStrictEqual(check(more).map(diagnostic => fixed(more, diagnostic)), [
                `${SCHEMA_LINE}\nvariables: { b: 2, }\nresources: []\n`,
                `${SCHEMA_LINE}\nvariables: { a: 1, }\nresources: []\n`,
            ]);
        });

        it('counts what an expression behind a YAML alias reads', () => {
            const text = `${SCHEMA_LINE}
metadata:
  message: &message "[parameters('environment')]"
  nested: &nested
    text: "[variables('label')]"
    list:
      - "[variables('item')]"
parameters:
  environment:
    type: string
    defaultValue: dev
  spare:
    type: string
    defaultValue: x
variables:
  label: a
  item: b
  spare: c
resources:
  - name: Show
    type: Microsoft.DSC.Debug/Echo
    properties:
      output: *message
  - name: More
    type: Microsoft.DSC.Debug/Echo
    properties:
      output: *nested
`;
            assert.deepStrictEqual(unused(check(text)), ["Parameter 'spare' is never used.", "Variable 'spare' is never used."]);
            // Without the aliases nothing reads them: expressions in `metadata` are not worked out.
            assert.deepStrictEqual(unused(check(text.replace('*message', 'hi').replace('*nested', 'hi'))).length, 5);
        });

        it('counts an alias in a user-defined function as the function reading its own parameter', () => {
            const text = `${SCHEMA_LINE}
metadata:
  who: &who "[parameters('who')]"
parameters:
  who:
    type: string
    defaultValue: you
functions:
  - namespace: My
    members:
      greet:
        parameters:
          - name: who
            type: string
        output:
          type: string
          value: *who
resources: []
`;
            assert.deepStrictEqual(unused(check(text)), ["Parameter 'who' is never used."]);
        });

        it('copes with an alias inside the value of its own anchor', () => {
            const text = `${SCHEMA_LINE}\nvariables:\n  a: 1\nresources:\n  - name: one\n    type: Microsoft.DSC.Debug/Echo\n    properties: &loop\n      output: "[variables('a')]"\n      again: *loop\n  - name: two\n    type: Microsoft.DSC.Debug/Echo\n    properties: *loop\n`;
            assert.deepStrictEqual(unused(check(text)), []);
        });

        it('offers no removal when an alias elsewhere needs an anchor of the entry', () => {
            const doc = (variables: string): string =>
                `${SCHEMA_LINE}\nvariables:\n${variables}resources:\n  - name: one\n    type: Microsoft.DSC.Debug/Echo\n    properties:\n      output: "[variables('used')]"\n`;
            // Removing `unused` would leave `*shared` without its anchor.
            const shared = only(check(doc('  unused: &shared 1\n  used: *shared\n')));
            assert.strictEqual(shared.message, "Variable 'unused' is never used.");
            assert.strictEqual(shared.fixes, undefined);
            // The same when the anchor is deeper in the entry, or on its key.
            assert.strictEqual(only(check(doc('  unused:\n    deep: &shared 1\n  used: *shared\n'))).fixes, undefined);
            assert.strictEqual(only(check(doc('  &shared unused: 1\n  used: *shared\n'))).fixes, undefined);
            // And in a flow mapping, and when the section would go along with its only entry.
            const flow = doc('').replace('variables:\n', 'variables: { unused: &shared 1, used: *shared }\n');
            assert.strictEqual(only(check(flow)).fixes, undefined);
            const section = `${SCHEMA_LINE}\nvariables:\n  unused: &shared 1\nresources:\n  - name: one\n    type: Microsoft.DSC.Debug/Echo\n    properties:\n      output: *shared\n`;
            assert.strictEqual(only(check(section)).fixes, undefined);

            // An anchor that only the entry itself uses, or that is defined again before it is used, goes with it.
            const own = doc('  unused:\n    a: &shared 1\n    b: *shared\n  used: 2\n');
            assert.strictEqual(fixed(own, only(check(own))), doc('  used: 2\n'));
            const again = doc('  unused: &shared 1\n  other: &shared 2\n  used: *shared\n');
            const [first, second] = check(again);
            assert.strictEqual(fixed(again, first), doc('  other: &shared 2\n  used: *shared\n'));
            assert.strictEqual(second.fixes, undefined);
        });
    });

    describe('security context', () => {
        const user: SecurityHost = { elevated: false, account: 'administrator' };
        const root: SecurityHost = { elevated: true, account: 'root' };
        const marked = (text: string, host: SecurityHost | undefined): string[] =>
            check(text, { host }).filter(diagnostic => diagnostic.code === 'securityContext').map(diagnostic => text.slice(diagnostic.start, diagnostic.end));

        it('marks a document that needs an administrator when VS Code is not running as one', () => {
            const text = `${SCHEMA_LINE}\ndirectives:\n  securityContext: elevated\nresources:\n  - name: a\n    type: Microsoft.DSC.Debug/Echo\n    properties:\n      output: hi\n`;
            const diagnostic = only(check(text, { host: user }));
            assert.strictEqual(diagnostic.code, 'securityContext');
            assert.strictEqual(diagnostic.severity, 'information');
            assert.strictEqual(text.slice(diagnostic.start, diagnostic.end), 'securityContext: elevated');
            assert.match(diagnostic.message, /must be run as administrator.*Start VS Code as administrator/);
            assert.deepStrictEqual(check(text, { host: { ...user, elevated: true } }), []);
            // Nothing is said when it isn't known how VS Code is running.
            assert.deepStrictEqual(check(text), []);
        });

        it('checks the document and every instance on its own, in directives and in metadata', () => {
            const text = `${SCHEMA_LINE}
metadata:
  Microsoft.DSC:
    securityContext: restricted
directives:
  securityContext: current
resources:
  - name: a
    type: Microsoft.DSC.Debug/Echo
    directives:
      securityContext: restricted
    properties:
      output: hi
  - name: b
    type: Microsoft.DSC.Debug/Echo
    directives:
      securityContext: elevated
    properties:
      output: hi
`;
            assert.deepStrictEqual(marked(text, root), ['securityContext: restricted', 'securityContext: restricted']);
            assert.match(check(text, { host: root }).filter(diagnostic => diagnostic.code === 'securityContext')[1].message, /^This instance must not be run as root/);
            assert.deepStrictEqual(marked(text, { ...root, elevated: false }), ['securityContext: elevated']);
        });
    });

    describe('version requirements', () => {
        const echo = (requireVersion: string): string =>
            `${SCHEMA_LINE}\nresources:\n  - name: Show\n    type: Microsoft.DSC.Debug/Echo\n    requireVersion: "${requireVersion}"\n    properties:\n      output: hello\n`;
        const versioned = (version: string): string => `${SCHEMA_LINE}\ndirectives:\n  version: "${version}"\nresources: []\n`;

        it('marks a version of dsc that this computer does not have', () => {
            const text = versioned('>=99.0.0');
            const diagnostic = only(check(text, { dscVersion: '3.2.0' }));
            assert.strictEqual(diagnostic.code, 'dscVersionUnsatisfied');
            assert.strictEqual(diagnostic.severity, 'warning');
            assert.strictEqual(text.slice(diagnostic.start, diagnostic.end), 'version: ">=99.0.0"');
            assert.strictEqual(diagnostic.message, "This document requires DSC '>=99.0.0', and this computer has DSC 3.2.0.");
        });

        it('says nothing about a version of dsc that is there, or that is not known', () => {
            assert.deepStrictEqual(check(versioned('>=3.2.0'), { dscVersion: '3.2.0' }), []);
            assert.deepStrictEqual(check(versioned('^3.1'), { dscVersion: '3.2.0' }), []);
            assert.deepStrictEqual(check(versioned('>=3.0.0, <4.0.0'), { dscVersion: '3.2.0' }), []);
            assert.deepStrictEqual(check(versioned('>=99.0.0')), []);
            // What can't be read as a requirement is not called unmet.
            assert.deepStrictEqual(check(versioned('the newest'), { dscVersion: '3.2.0' }), []);
        });

        it('explains why a pre-release of dsc does not meet a requirement that looks met', () => {
            const diagnostic = only(check(versioned('>=3.0.0'), { dscVersion: '3.4.0-preview.6' }));
            assert.strictEqual(
                diagnostic.message,
                "This document requires DSC '>=3.0.0', and this computer has DSC 3.4.0-preview.6."
                + ' 3.4.0-preview.6 is a pre-release, and a pre-release only meets a requirement that names a pre-release of the same version.',
            );
            assert.deepStrictEqual(check(versioned('>=3.4.0-preview.1'), { dscVersion: '3.4.0-preview.6' }), []);
            assert.doesNotMatch(only(check(versioned('>=99.0.0'), { dscVersion: '3.4.0-preview.6' })).message, /pre-release/);
        });

        it('marks a version of a resource that this computer does not have', () => {
            const text = echo('>=99.0.0');
            const diagnostic = only(check(text));
            assert.strictEqual(diagnostic.code, 'unsatisfiedRequireVersion');
            assert.strictEqual(diagnostic.severity, 'warning');
            assert.strictEqual(text.slice(diagnostic.start, diagnostic.end), 'requireVersion: ">=99.0.0"');
            assert.strictEqual(diagnostic.message, "This instance requires Microsoft.DSC.Debug/Echo '>=99.0.0', and this computer has version 1.0.0.");
            for (const met of ['>=1.0.0', '=1.0.0', '^1.0', '~1.0.0', '>=0.5.0, <2.0.0']) {
                assert.deepStrictEqual(check(echo(met)), [], met);
            }
        });

        it('looks at every installed version of the resource', () => {
            const resources = [
                ...defaultResources.filter(candidate => candidate.type !== 'Microsoft.DSC.Debug/Echo'),
                resource('Microsoft.DSC.Debug/Echo', { version: '2.1.0', versions: ['2.1.0', '1.0.0'] }),
            ];
            assert.deepStrictEqual(check(echo('=1.0.0'), { resources }), []);
            assert.deepStrictEqual(check(echo('^2.0'), { resources }), []);
            assert.strictEqual(
                only(check(echo('>=3.0.0'), { resources })).message,
                "This instance requires Microsoft.DSC.Debug/Echo '>=3.0.0', and this computer has versions 2.1.0 and 1.0.0.",
            );
        });

        it('meets a date version only with that date', () => {
            const resources = [...defaultResources, resource('Dated/Thing', { version: '2026-02-03' })];
            const dated = (requireVersion: string): string =>
                `${SCHEMA_LINE}\nresources:\n  - name: a\n    type: Dated/Thing\n    requireVersion: "${requireVersion}"\n`;
            assert.deepStrictEqual(check(dated('2026-02-03'), { resources }), []);
            assert.deepStrictEqual(codes(check(dated('2026-11-27'), { resources })), ['unsatisfiedRequireVersion']);
            assert.deepStrictEqual(codes(check(dated('>=1.0.0'), { resources })), ['unsatisfiedRequireVersion']);
        });

        it('leaves alone what it cannot judge', () => {
            // The type is reported as unknown; its version has nothing to add.
            const unknown = `${SCHEMA_LINE}\nresources:\n  - name: a\n    type: Not/Installed\n    requireVersion: ">=1.0.0"\n`;
            assert.deepStrictEqual(codes(check(unknown)), ['unknownResource']);
            assert.deepStrictEqual(check(echo('whatever works')), []);
            const noVersion = [resource('No/Version', { version: undefined })];
            assert.deepStrictEqual(check(`${SCHEMA_LINE}\nresources:\n  - name: a\n    type: No/Version\n    requireVersion: ">=1.0.0"\n`, { resources: noVersion }), []);
        });

        it('checks the instances of a group and JSON documents', () => {
            const nested = `${SCHEMA_LINE}
resources:
  - name: group
    type: Microsoft.DSC/Group
    properties:
      $schema: https://aka.ms/dsc/schemas/v3/bundled/config/document.json
      resources:
        - name: inner
          type: Microsoft.DSC.Debug/Echo
          requireVersion: "=2.0.0"
          properties:
            output: hi
`;
            assert.deepStrictEqual(codes(check(nested)), ['unsatisfiedRequireVersion']);

            const json = JSON.stringify({
                $schema: 'https://aka.ms/dsc/schemas/v3/bundled/config/document.json',
                directives: { version: '>=99.0.0' },
                resources: [{ name: 'a', type: 'Microsoft.DSC.Debug/Echo', requireVersion: '<1.0.0', properties: { output: 'hi' } }],
            }, null, 2);
            const found = check(json, { isJson: true, dscVersion: '3.2.0' });
            assert.deepStrictEqual(codes(found), ['dscVersionUnsatisfied', 'unsatisfiedRequireVersion']);
            assert.deepStrictEqual(found.map(diagnostic => json.slice(diagnostic.start, diagnostic.end)), ['"version": ">=99.0.0"', '"requireVersion": "<1.0.0"']);
        });
    });

    describe('conditions', () => {
        const echo = (condition: string): string =>
            `${SCHEMA_LINE}\nresources:\n  - name: Show\n    type: Microsoft.DSC.Debug/Echo\n    condition: ${condition}\n    properties:\n      output: hello\n`;
        const answer = (condition: string): string =>
            `${SCHEMA_LINE}\nresources: []\noutputs:\n  answer:\n    type: string\n    condition: ${condition}\n    value: hello\n`;

        it('marks a condition that is text and not an expression', () => {
            const text = echo('"true"');
            const diagnostic = only(check(text));
            assert.strictEqual(diagnostic.code, 'conditionNotExpression');
            assert.strictEqual(diagnostic.severity, 'warning');
            assert.strictEqual(text.slice(diagnostic.start, diagnostic.end), '"true"');
            assert.strictEqual(
                diagnostic.message,
                'This condition is text, not an expression, so dsc always skips this instance. Write it as an expression in square brackets.',
            );
        });

        it('turns the texts true and false into the expression that was meant', () => {
            for (const [written, expression] of [['"true"', '"[true()]"'], ["'false'", '"[false()]"'], ['"True"', '"[true()]"'], ['" FALSE "', '"[false()]"']]) {
                const text = echo(written);
                const diagnostic = only(check(text));
                assert.strictEqual(diagnostic.fixes?.[0].title, `Change to ${expression}`);
                const repaired = fixed(text, diagnostic);
                assert.ok(repaired.includes(`    condition: ${expression}\n`), repaired);
                assert.deepStrictEqual(check(repaired), []);
            }
        });

        it('marks other text without a fix, also when it is empty or has escaped brackets', () => {
            for (const written of ['enabled', '"yes"', '""', '"[[true()]"', "\"equals(parameters('os'), 'linux')\""]) {
                const diagnostic = only(check(echo(written)));
                assert.strictEqual(diagnostic.code, 'conditionNotExpression', written);
                assert.strictEqual(diagnostic.fixes, undefined, written);
            }
        });

        it('leaves expressions and a condition that is still being typed alone', () => {
            assert.deepStrictEqual(check(echo('"[true()]"')), []);
            assert.deepStrictEqual(check(echo('"[equals(1, 1)]"')), []);
            assert.deepStrictEqual(check(echo('')), []);
        });

        it('marks the condition of an output', () => {
            const text = answer('"false"');
            const diagnostic = only(check(text));
            assert.strictEqual(diagnostic.code, 'conditionNotExpression');
            assert.strictEqual(text.slice(diagnostic.start, diagnostic.end), '"false"');
            assert.match(diagnostic.message, /so dsc never returns this output\./);
            const repaired = fixed(text, diagnostic);
            assert.ok(repaired.includes('    condition: "[false()]"\n'), repaired);
            assert.deepStrictEqual(check(repaired), []);
            assert.deepStrictEqual(check(answer('"[true()]"')), []);
        });

        it('marks the condition of an instance inside a group', () => {
            const text = `${HEAD}  - name: g\n    type: Microsoft.DSC/Group\n    properties:\n      resources:\n        - name: Show\n          type: Microsoft.DSC.Debug/Echo\n          condition: "true"\n          properties:\n            output: hello\n`;
            const diagnostic = only(check(text));
            assert.strictEqual(diagnostic.code, 'conditionNotExpression');
            assert.ok(fixed(text, diagnostic).includes('          condition: "[true()]"\n'));
        });

        it('offers the expression for a condition that is a boolean, and not the quotes that would make it text', () => {
            for (const text of [echo('true'), answer('false')]) {
                const diagnostic = only(check(text));
                assert.strictEqual(diagnostic.code, 'type');
                assert.strictEqual(diagnostic.fixes?.length, 1);
                const repaired = fixed(text, diagnostic);
                assert.match(repaired, /\n {4}condition: "\[(true|false)\(\)\]"\n/);
                assert.deepStrictEqual(check(repaired), []);
            }
            // Another value that should be a string still gets its quotes.
            const number = only(check(echo('1')));
            assert.strictEqual(number.fixes?.[0].title, 'Quote the value');
        });

        it('does the same in a JSON document', () => {
            const text = JSON.stringify({
                $schema: 'https://aka.ms/dsc/schemas/v3/bundled/config/document.json',
                resources: [{ name: 'Show', type: 'Microsoft.DSC.Debug/Echo', condition: 'true', properties: { output: 'hello' } }],
                outputs: { answer: { type: 'string', condition: 'never', value: 'hello' } },
            }, null, 2);
            const found = check(text, { isJson: true });
            assert.deepStrictEqual(codes(found), ['conditionNotExpression', 'conditionNotExpression']);
            assert.deepStrictEqual(found.map(diagnostic => text.slice(diagnostic.start, diagnostic.end)), ['"true"', '"never"']);
            assert.ok(fixed(text, found[0]).includes('"condition": "[true()]"'));
            assert.strictEqual(found[1].fixes, undefined);
        });
    });

    describe('JSON documents', () => {
        it('validates JSON the same way', () => {
            const text = JSON.stringify({
                $schema: 'https://aka.ms/dsc/schemas/v3/bundled/config/document.json',
                resources: [
                    { name: 'svc', type: 'Microsoft.Windows/Service', properties: { name: 'Spooler', startType: 'manual', extra: true } },
                ],
            }, null, '\t');
            const diagnostics = check(text, { isJson: true });
            assert.deepStrictEqual(codes(diagnostics), ['enum', 'unknownProperty']);
            assert.strictEqual(text.slice(diagnostics[0].start, diagnostics[0].end), '"manual"');
            assert.ok(fixed(text, diagnostics[0]).includes('"startType": "Manual"'));
        });
    });

    describe('include paths', () => {
        const includeResources = [
            ...defaultResources,
            resource('Microsoft.DSC/Include', {
                schema: {
                    type: 'object',
                    required: ['configurationFile'],
                    properties: {
                        configurationFile: { type: 'string' },
                        parametersFile: { type: 'string' },
                    },
                    additionalProperties: false,
                },
            }),
        ];

        it('accepts existing included files and in-folder relative paths', () => {
            const text = `${HEAD}  - name: Base
    type: Microsoft.DSC/Include
    properties:
      configurationFile: sub/../base.dsc.yaml
      parametersFile: base.dsc.parameters.yaml
`;
            const diagnostics = check(text, {
                resources: includeResources,
                includeChecker: { baseDir: '/configs', fileExists: () => true },
            });
            assert.deepStrictEqual(diagnostics, []);
        });

        it('warns when an included file does not exist', () => {
            const text = `${HEAD}  - name: Base
    type: Microsoft.DSC/Include
    properties:
      configurationFile: "missing.dsc.yaml"
      parametersFile: existing.parameters.yaml
`;
            const diagnostic = only(check(text, {
                resources: includeResources,
                includeChecker: {
                    baseDir: '/configs',
                    fileExists: (_dir, rawPath) => rawPath === 'existing.parameters.yaml',
                },
            }));
            assert.strictEqual(diagnostic.code, 'missingIncludeFile');
            assert.strictEqual(diagnostic.severity, 'warning');
            assert.strictEqual(text.slice(diagnostic.start, diagnostic.end), 'missing.dsc.yaml');
            assert.match(diagnostic.message, /was not found/);
        });

        it('warns when a relative include path escapes the document folder', () => {
            const text = `${HEAD}  - name: Base
    type: Microsoft.DSC/Include
    properties:
      configurationFile: ../base.dsc.yaml
      parametersFile: sub/../../base.parameters.yaml
`;
            const diagnostics = check(text, { resources: includeResources });
            assert.deepStrictEqual(codes(diagnostics), ['invalidIncludePath', 'invalidIncludePath']);
            assert.strictEqual(diagnostics[0].severity, 'warning');
            assert.strictEqual(diagnostics[0].message, "Include path '../base.dsc.yaml' cannot navigate above the document's folder.");
            assert.strictEqual(text.slice(diagnostics[0].start, diagnostics[0].end), '../base.dsc.yaml');
            assert.strictEqual(text.slice(diagnostics[1].start, diagnostics[1].end), 'sub/../../base.parameters.yaml');
        });

        it('warns without probing on UNC, device, and drive-relative include paths', () => {
            const text = `${HEAD}  - name: Base
    type: Microsoft.DSC/Include
    properties:
      configurationFile: '\\\\server\\share\\base.dsc.yaml'
      parametersFile: 'C:..\\secret.parameters.yaml'
`;
            let probed = false;
            const diagnostics = check(text, {
                resources: includeResources,
                includeChecker: {
                    baseDir: '/configs',
                    fileExists: () => {
                        probed = true;
                        return true;
                    },
                },
            });
            assert.strictEqual(probed, false);
            assert.deepStrictEqual(codes(diagnostics), ['invalidIncludePath', 'invalidIncludePath']);
            assert.match(diagnostics[0].message, /UNC or device path/);
            assert.match(diagnostics[1].message, /drive-relative path/);
        });

        it('skips existence checks without baseDir and skips expressions', () => {
            const text = `${SCHEMA_LINE}\nparameters:\n  config:\n    type: string\nresources:\n  - name: Base
    type: Microsoft.DSC/Include
    properties:
      configurationFile: "[parameters('config')]"
      parametersFile: unverified.parameters.yaml
`;
            assert.deepStrictEqual(check(text, { resources: includeResources }), []);
        });
    });
});
