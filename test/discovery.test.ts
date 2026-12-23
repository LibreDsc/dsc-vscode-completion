// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, it } from 'mocha';
import { normalizeFunction, bundledFunctions } from '../src/data/functions';
import {
    adapterForPsCache, adaptersToQuery, elevatedFromGroups, extractSchema, helpListsCommand, mcpToolPayload, parameterFileCandidates, parameterValues,
    newestPerType, parseJsonLines, parseVersion, powerShellTypeToSchema, psAdapterCacheToResources, toResourceInfo, traceMessage,
} from '../src/discovery/parsers';
import { DscLocator } from '../src/discovery/dscLocator';
import { Log } from '../src/types';
import { resource } from './helpers';

const quiet: Log = { trace: () => undefined, debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined };

describe('Discovery parsers', () => {
    describe('parseJsonLines', () => {
        it('parses one object per line', () => {
            assert.deepStrictEqual(parseJsonLines('{"type":"A/B"}\r\n{"type":"C/D"}\n\n'), [{ type: 'A/B' }, { type: 'C/D' }]);
        });

        it('accepts a single pretty-printed value', () => {
            assert.deepStrictEqual(parseJsonLines('[\n  {"type": "A/B"}\n]'), [{ type: 'A/B' }]);
            assert.deepStrictEqual(parseJsonLines('{\n  "type": "A/B"\n}'), [{ type: 'A/B' }]);
        });

        it('returns nothing for empty output', () => {
            assert.deepStrictEqual(parseJsonLines('  \n'), []);
        });
    });

    it('parses the dsc version', () => {
        assert.strictEqual(parseVersion('dsc 3.2.0\n'), '3.2.0');
        assert.strictEqual(parseVersion('dsc 3.4.0-preview.4'), '3.4.0-preview.4');
        assert.strictEqual(parseVersion('nonsense'), undefined);
    });

    it('reads from the help whether dsc has a command', () => {
        const commands = (...extra: string[]): string => [
            'Apply a configuration document',
            '',
            'Usage: dsc.exe config [OPTIONS] <COMMAND>',
            '',
            'Commands:',
            '  get     Retrieve the current configuration',
            '  export  Export the current configuration',
            ...extra,
            '  help    Print this message or the help of the given subcommand(s)',
            '',
            'Options:',
            '  -p, --parameters <PARAMETERS>  Parameters to pass to the configuration as JSON or YAML',
        ].join('\r\n');
        // dsc 3.4.0-preview.3 has a hidden `resolve` that does something else; it is not listed.
        assert.strictEqual(helpListsCommand(commands(), 'resolve'), false);
        assert.strictEqual(helpListsCommand(commands('  resolve  Resolve the current configuration'), 'resolve'), true);
        assert.strictEqual(helpListsCommand('Usage: dsc.exe config resolve [OPTIONS]', 'resolve'), false);
    });

    it('strips the timestamp and level from a trace line', () => {
        assert.strictEqual(
            traceMessage("2026-12-10T16:44:26.885841Z ERROR Validation: Function 'envvar' requires runtime information\r"),
            "Validation: Function 'envvar' requires runtime information",
        );
        assert.strictEqual(traceMessage('ERROR the configuration is invalid'), 'the configuration is invalid');
        assert.strictEqual(traceMessage('no output'), 'no output');
    });

    it('reads the values of a parameters file the way dsc does', () => {
        assert.deepStrictEqual(parameterValues({ parameters: { environment: 'dev', count: 2 } }), { environment: 'dev', count: 2 });
        // Every entry has a `value`: those are wrappers.
        assert.deepStrictEqual(parameterValues({ parameters: { environment: { value: 'dev' }, payload: { value: { a: 1 } } } }), { environment: 'dev', payload: { a: 1 } });
        // Not every entry has one: `payload` is an object that happens to have a `value`.
        assert.deepStrictEqual(parameterValues({ parameters: { environment: 'dev', payload: { value: 'data' } } }), { environment: 'dev', payload: { value: 'data' } });
        assert.strictEqual(parameterValues({ parameters: ['a'] }), undefined);
        assert.strictEqual(parameterValues('nonsense'), undefined);
    });

    it('reads from the groups of a Windows account whether the process is elevated', () => {
        const groups = (label: string): string => [
            '"Everyone","Well-known group","S-1-1-0","Mandatory group, Enabled by default, Enabled group"',
            '"BUILTIN\\Administrators","Alias","S-1-5-32-544","Group used for deny only"',
            label,
        ].join('\r\n');
        assert.strictEqual(elevatedFromGroups(groups('"Mandatory Label\\Medium Mandatory Level","Label","S-1-16-8192",""')), false);
        assert.strictEqual(elevatedFromGroups(groups('"Mandatory Label\\High Mandatory Level","Label","S-1-16-12288",""')), true);
        // The names are translated; the SID is not. Services run at the system level.
        assert.strictEqual(elevatedFromGroups(groups('"Verbindliche Beschriftung\\Systemverbindlichkeitsstufe","Bezeichnung","S-1-16-16384",""')), true);
        assert.strictEqual(elevatedFromGroups(groups('')), undefined);
    });

    describe('newestPerType', () => {
        const listed = (type: string, version?: string) => toResourceInfo({ type, version })!;

        it('keeps the newest version of a type and notes the others', () => {
            const resources = newestPerType([
                listed('Test/Thing', '1.2.0'),
                listed('Other/Thing', '0.1.0'),
                listed('test/thing', '1.10.0'),
                listed('Test/Thing', '1.10.0-rc.1'),
            ]);
            assert.deepStrictEqual(resources.map(resource => [resource.type, resource.version]), [['test/thing', '1.10.0'], ['Other/Thing', '0.1.0']]);
            assert.deepStrictEqual(resources[0].versions, ['1.10.0', '1.10.0-rc.1', '1.2.0']);
            assert.strictEqual(resources[1].versions, undefined);
        });

        it('leaves a type alone that is listed once, or twice with the same version', () => {
            assert.strictEqual(newestPerType([listed('Test/Thing')])[0].versions, undefined);
            assert.strictEqual(newestPerType([listed('Test/Thing', '1.0.0'), listed('Test/Thing', '1.0.0')])[0].versions, undefined);
        });
    });

    describe('toResourceInfo', () => {
        it('reads a resource with an embedded schema', () => {
            const info = toResourceInfo({
                type: 'Microsoft.Windows/Registry',
                kind: 'resource',
                version: '1.0.0',
                capabilities: ['get', 'set'],
                description: 'Registry',
                directory: 'C:\\dsc',
                deprecationMessage: null,
                requireAdapter: null,
                manifest: { schema: { embedded: { type: 'object', properties: { keyPath: { type: 'string' } } } } },
            });
            assert.strictEqual(info?.source, 'manifest');
            assert.strictEqual(info?.schemaState, 'loaded');
            assert.ok(info?.schema?.properties?.keyPath);
            assert.strictEqual(info?.directory, 'C:\\dsc');
            assert.strictEqual(info?.requireAdapter, undefined);
        });

        it('marks resources whose schema comes from a command as not loaded', () => {
            const info = toResourceInfo({ type: 'Microsoft/OSInfo', kind: 'Resource', manifest: { schema: { command: { executable: 'osinfo' } } } });
            assert.strictEqual(info?.kind, 'resource');
            assert.strictEqual(info?.schema, undefined);
            assert.strictEqual(info?.schemaState, 'unknown');
            assert.strictEqual(info?.source, 'command');
        });

        it('reads adapted resources with an adapted manifest', () => {
            const info = toResourceInfo({
                type: 'PSTest/Thing',
                kind: 'resource',
                requireAdapter: 'Microsoft.Adapter/PowerShell',
                adaptedManifest: { schema: { embedded: { type: 'object', properties: { name: { type: 'string' } } } } },
            });
            assert.strictEqual(info?.source, 'adapter');
            assert.strictEqual(info?.schemaState, 'loaded');
        });

        it('keeps property names an adapter reports without a schema', () => {
            const info = toResourceInfo({ type: 'PSTest/Other', properties: ['Name', 'Ensure'] }, 'Microsoft.Windows/WindowsPowerShell');
            assert.strictEqual(info?.requireAdapter, 'Microsoft.Windows/WindowsPowerShell');
            assert.deepStrictEqual(Object.keys(info?.schema?.properties ?? {}), ['Name', 'Ensure']);
            assert.strictEqual(info?.schemaState, 'unknown');
        });

        it('rejects entries without a type', () => {
            assert.strictEqual(toResourceInfo({ kind: 'resource' }), undefined);
            assert.strictEqual(toResourceInfo('text'), undefined);
        });

        it('accepts a schema given directly', () => {
            assert.ok(extractSchema({ schema: { type: 'object', properties: {} } }));
            assert.strictEqual(extractSchema({ schema: { command: { executable: 'x' } } }), undefined);
        });
    });

    describe('PowerShell adapter cache', () => {
        it('maps PowerShell types to schemas', () => {
            assert.deepStrictEqual(powerShellTypeToSchema('[string]'), { type: 'string' });
            assert.deepStrictEqual(powerShellTypeToSchema('System.Int32'), { type: 'integer' });
            assert.deepStrictEqual(powerShellTypeToSchema('[bool]'), { type: 'boolean' });
            assert.deepStrictEqual(powerShellTypeToSchema('[string[]]'), { type: 'array', items: { type: 'string' } });
            assert.deepStrictEqual(powerShellTypeToSchema('[Ensure]'), { description: 'PowerShell type: [Ensure]' });
        });

        it('converts cache entries into resources', () => {
            const resources = psAdapterCacheToResources({
                ResourceCache: [
                    {
                        Type: 'Microsoft.WinGet.DSC/WinGetPackage',
                        DscResourceInfo: {
                            Version: { Major: 1, Minor: 9, Build: 2, Revision: -1 },
                            Properties: [
                                { Name: 'Id', PropertyType: '[string]', IsMandatory: true },
                                { Name: 'UseLatest', PropertyType: '[bool]', IsMandatory: false },
                            ],
                        },
                    },
                ],
            }, 'Microsoft.Adapter/PowerShell');
            assert.strictEqual(resources.length, 1);
            assert.strictEqual(resources[0].version, '1.9.2');
            assert.strictEqual(resources[0].requireAdapter, 'Microsoft.Adapter/PowerShell');
            assert.deepStrictEqual(resources[0].schema?.required, ['Id']);
            assert.strictEqual(resources[0].schema?.properties?.UseLatest.type, 'boolean');
        });

        it('ignores files with another shape', () => {
            assert.deepStrictEqual(psAdapterCacheToResources({ Other: [] }, undefined), []);
        });
    });

    describe('adapters', () => {
        const adapters = [
            resource('Microsoft.DSC/PowerShell', { kind: 'adapter' }),
            resource('Microsoft.Windows/WindowsPowerShell', { kind: 'adapter' }),
            resource('Microsoft.Adapter/PowerShell', { kind: 'adapter' }),
            resource('Microsoft.Windows/WMI', { kind: 'adapter' }),
            resource('Microsoft.Windows/Registry'),
        ];

        it('prefers the current adapters over the ones they replace', () => {
            assert.deepStrictEqual(
                adaptersToQuery(adapters).map(adapter => adapter.type),
                ['Microsoft.Windows/WindowsPowerShell', 'Microsoft.Adapter/PowerShell', 'Microsoft.Windows/WMI'],
            );
        });

        it('keeps the legacy adapters when they are all there is', () => {
            assert.deepStrictEqual(adaptersToQuery(adapters.slice(0, 2)).map(adapter => adapter.type), ['Microsoft.DSC/PowerShell', 'Microsoft.Windows/WindowsPowerShell']);
        });

        it('finds the adapter a PowerShell cache file belongs to', () => {
            assert.strictEqual(adapterForPsCache('PSAdapterCache.json', adapters)?.type, 'Microsoft.Adapter/PowerShell');
            assert.strictEqual(adapterForPsCache('WindowsPSAdapterCache.json', adapters)?.type, 'Microsoft.Windows/WindowsPowerShell');
        });
    });

    it('reads structured and text MCP tool results', () => {
        assert.deepStrictEqual(mcpToolPayload({ structuredContent: { type: 'A/B' } }), { type: 'A/B' });
        assert.deepStrictEqual(mcpToolPayload({ content: [{ type: 'text', text: '{"type":"A/B"}' }] }), { type: 'A/B' });
        assert.strictEqual(mcpToolPayload({ content: [{ type: 'text', text: 'oops' }] }), undefined);
    });

    it('proposes parameter file names', () => {
        assert.deepStrictEqual(parameterFileCandidates('web.dsc.config.yaml').slice(0, 4), [
            'web.dsc.parameters.yaml', 'web.dsc.parameters.yml', 'web.dsc.parameters.json', 'web.parameters.yaml',
        ]);
        assert.ok(parameterFileCandidates('web.dsc.yaml').includes('web.parameters.yaml'));
        // A document that is known by its `$schema` has no `.dsc` in its name.
        assert.deepStrictEqual(parameterFileCandidates('machine.yaml'), ['machine.parameters.yaml', 'machine.parameters.yml', 'machine.parameters.json']);
        assert.ok(parameterFileCandidates('machine.json').includes('machine.parameters.json'));
        assert.deepStrictEqual(parameterFileCandidates('notes.txt'), []);
    });

    describe('functions', () => {
        it('normalises definitions printed by dsc', () => {
            const fn = normalizeFunction({
                category: ['array', 'string'],
                name: 'concat',
                description: 'Concatenates',
                syntax: 'concat( <a>, <b>, ... )',
                minArgs: 2,
                // What is left of the 18446744073709551615 that dsc prints once it is read as a number.
                maxArgs: 2 ** 64,
                acceptedArgOrderedTypes: [['string', 'array']],
                returnTypes: ['string'],
            });
            assert.strictEqual(fn?.maxArgs, Infinity);
            assert.deepStrictEqual(fn?.category, ['Array', 'String']);
            assert.deepStrictEqual(fn?.returnTypes, ['String']);
        });

        it('ships a bundled list as a fallback', () => {
            const functions = bundledFunctions();
            assert.ok(functions.length > 50);
            const resourceId = functions.find(fn => fn.name === 'resourceId');
            assert.strictEqual(resourceId?.minArgs, 2);
            assert.strictEqual(resourceId?.maxArgs, 2);
            assert.strictEqual(functions.find(fn => fn.name === 'concat')?.maxArgs, Infinity);
        });
    });
});

describe('DscLocator', () => {
    const executable = process.platform === 'win32' ? 'dsc.exe' : 'dsc';

    function withTempDirectories(run: (first: string, second: string) => void): void {
        const base = fs.mkdtempSync(path.join(os.tmpdir(), 'dsc-locator-'));
        const first = path.join(base, 'first');
        const second = path.join(base, 'second');
        fs.mkdirSync(first);
        fs.mkdirSync(second);
        const originalPath = process.env.PATH;
        try {
            run(first, second);
        } finally {
            process.env.PATH = originalPath;
            fs.rmSync(base, { recursive: true, force: true });
        }
    }

    it('finds dsc in PATH and reports its directory', () => {
        withTempDirectories((first, second) => {
            fs.writeFileSync(path.join(second, executable), '');
            process.env.PATH = [first, second].join(path.delimiter);
            const locator = new DscLocator(quiet, () => undefined);
            assert.strictEqual(locator.find(), path.join(second, executable));
            assert.strictEqual(locator.getRoot(), second);
        });
    });

    it('prefers the configured path, given as a file or as a folder', () => {
        withTempDirectories((first, second) => {
            fs.writeFileSync(path.join(first, executable), '');
            fs.writeFileSync(path.join(second, executable), '');
            process.env.PATH = first;
            assert.strictEqual(new DscLocator(quiet, () => path.join(second, executable)).find(), path.join(second, executable));
            assert.strictEqual(new DscLocator(quiet, () => second).find(), path.join(second, executable));
        });
    });

    it('falls back to PATH when the configured path is wrong, and notices changes after a reset', () => {
        withTempDirectories((first, second) => {
            process.env.PATH = first;
            const locator = new DscLocator(quiet, () => path.join(second, 'missing'));
            assert.strictEqual(locator.find(), undefined);
            assert.strictEqual(locator.getRoot(), undefined);
            fs.writeFileSync(path.join(first, executable), '');
            assert.strictEqual(locator.find(), undefined, 'the result is remembered until reset');
            locator.reset();
            assert.strictEqual(locator.find(), path.join(first, executable));
        });
    });

    it('does not mistake a folder for the executable', () => {
        withTempDirectories(first => {
            fs.mkdirSync(path.join(first, executable));
            process.env.PATH = first;
            assert.strictEqual(new DscLocator(quiet, () => undefined).find(), undefined);
        });
    });
});
