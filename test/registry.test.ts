// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { after, before, beforeEach, describe, it } from 'mocha';
import { DscCli } from '../src/discovery/dscCli';
import { DscLocator } from '../src/discovery/dscLocator';
import { PersistentCache } from '../src/discovery/persistentCache';
import { RegistryOptions, ResourceRegistry } from '../src/discovery/resourceRegistry';
import { Log } from '../src/types';

const quiet: Log = { trace: () => undefined, debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined };

// These tests run the real discovery code against a fake dsc executable. Node can't start a
// script as an executable on Windows without a shell, so they are skipped there (CI runs on Linux).
const runnable = process.platform !== 'win32';

(runnable ? describe : describe.skip)('Discovery against a fake dsc', function () {
    // Every test starts several processes; give slow CI machines room.
    this.timeout(30000);

    let directory: string;
    let fakeDsc: string;
    let logFile: string;
    let cacheFile: string;

    before(() => {
        directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dsc-vscode-test-'));
        fakeDsc = path.join(directory, 'dsc');
        logFile = path.join(directory, 'invocations.log');
        cacheFile = path.join(directory, 'cache', 'vscode-completion-cache.json');
        const fixture = path.join(__dirname, 'fixtures', 'fake-dsc.js');
        fs.writeFileSync(fakeDsc, `#!/bin/sh\nexec "${process.execPath}" "${fixture}" "$@"\n`, { mode: 0o755 });
        process.env.FAKE_DSC_LOG = logFile;
    });

    after(() => {
        delete process.env.FAKE_DSC_LOG;
        delete process.env.FAKE_DSC_OSINFO_VERSION;
        delete process.env.FAKE_DSC_SERVER;
        fs.rmSync(directory, { recursive: true, force: true });
    });

    beforeEach(() => {
        fs.rmSync(logFile, { force: true });
    });

    function invocations(): string[] {
        return fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf-8').split('\n').filter(line => line.length > 0) : [];
    }

    function create(options: Partial<RegistryOptions> = {}): { registry: ResourceRegistry; cli: DscCli } {
        const locator = new DscLocator(quiet, () => fakeDsc);
        const cli = new DscCli(locator, quiet);
        const cache = new PersistentCache(quiet, cacheFile);
        const registry = new ResourceRegistry(quiet, locator, cli, cache, () => ({ useMcp: false, adaptedResources: true, ...options }));
        return { registry, cli };
    }

    describe('DscCli', () => {
        it('reads the version', async () => {
            assert.strictEqual(await create().cli.version(), '3.9.0-test');
        });

        it('passes a document through stdin and reports trace lines', async () => {
            const lines: string[] = [];
            const result = await create().cli.run(['--trace-level', 'warn', 'config', 'get', '--file', '-', '--output-format', 'json'], {
                input: 'resources: []',
                onStderr: line => lines.push(line),
            });
            assert.strictEqual(result.code, 0);
            assert.strictEqual(JSON.parse(result.stdout).results[0].result.actualState.received, 'resources: []'.length);
            assert.deepStrictEqual(lines, ['INFO running get']);
        });

        it('returns the exit code and stderr of a failing command', async () => {
            const result = await create().cli.run(['config', 'test', '--file', '-'], { input: 'FAIL' });
            assert.strictEqual(result.code, 2);
            assert.match(result.stderr, /the configuration is invalid/);
        });

        it('kills a command that runs past its timeout', async () => {
            const started = Date.now();
            const result = await create().cli.run(['sleep'], { timeout: 300 });
            assert.strictEqual(result.timedOut, true);
            assert.ok(Date.now() - started < 10000);
        });

        it('can be cancelled', async () => {
            const controller = new AbortController();
            const pending = create().cli.run(['sleep'], { signal: controller.signal });
            setTimeout(() => controller.abort(), 100);
            await assert.rejects(pending, /Cancelled/);
        });

        it('knows whether dsc can resolve a document', async () => {
            assert.strictEqual(await create().cli.supportsConfigResolve(), true);
            process.env.FAKE_DSC_NO_RESOLVE = '1';
            try {
                assert.strictEqual(await create().cli.supportsConfigResolve(), false);
            } finally {
                delete process.env.FAKE_DSC_NO_RESOLVE;
            }
        });
    });

    describe('ResourceRegistry', () => {
        it('discovers resources, schemas, functions and the document schema', async () => {
            fs.rmSync(path.dirname(cacheFile), { recursive: true, force: true });
            const { registry } = create();
            let notifications = 0;
            registry.onDidChange(() => notifications++);
            await registry.refresh();

            const status = registry.getStatus();
            assert.strictEqual(status.state, 'ready');
            assert.strictEqual(status.dscVersion, '3.9.0-test');
            assert.strictEqual(status.canResolve, true);
            assert.ok(notifications > 0);
            assert.strictEqual(registry.isReady(), true);

            // Embedded schema, straight from the listing.
            const registryResource = registry.getResource('microsoft.windows/REGISTRY');
            assert.strictEqual(registryResource?.schemaState, 'loaded');
            assert.strictEqual(registryResource?.source, 'manifest');
            // Schema that has to be asked for.
            const osInfo = registry.getResource('Microsoft/OSInfo');
            assert.strictEqual(osInfo?.schemaState, 'loaded');
            assert.deepStrictEqual(osInfo?.schema?.properties?.family.enum, ['Linux', 'macOS', 'Windows']);
            // No schema available.
            assert.strictEqual(registry.getResource('Microsoft.DSC/Group')?.schemaState, 'unavailable');

            // Adapted resources, from the current adapter only.
            assert.strictEqual(registry.getResource('PSTest/Thing')?.requireAdapter, 'Microsoft.Adapter/PowerShell');
            assert.strictEqual(registry.getResource('PSTest/Thing')?.schemaState, 'loaded');
            assert.deepStrictEqual(Object.keys(registry.getResource('PSTest/NoSchema')?.schema?.properties ?? {}), ['Name', 'Ensure']);
            assert.strictEqual(registry.getResource('PSTest/NoSchema')?.schemaState, 'unknown');
            assert.deepStrictEqual(registry.getAdapters().map(adapter => adapter.type).sort(), ['Microsoft.Adapter/PowerShell', 'Microsoft.DSC/PowerShell']);
            const adapterQueries = invocations().filter(line => line.includes('--adapter'));
            assert.deepStrictEqual(adapterQueries, ['resource list --adapter Microsoft.Adapter/PowerShell --output-format json']);

            // Functions and the document schema come from dsc, not from the bundled fallbacks.
            assert.deepStrictEqual(registry.getFunctions().map(fn => fn.name), ['concat', 'parameters', 'brandNew']);
            assert.strictEqual(registry.getFunctions()[0].maxArgs, Infinity);
            assert.ok(registry.getConfigSchema().properties?.fakeOnly);
            assert.deepStrictEqual(registry.getWatchDirectories(), [path.dirname(fakeDsc), '/opt/dsc']);
        });

        it('serves the cache at once and only asks dsc for what can have changed', async () => {
            const { registry } = create();
            registry.start();
            // Available before dsc has answered anything.
            assert.ok(registry.getResource('Microsoft/OSInfo')?.schema);
            assert.ok(registry.getResource('PSTest/Thing'));
            assert.strictEqual(registry.isReady(), true);
            assert.strictEqual(registry.getFunctions().find(fn => fn.name === 'concat')?.maxArgs, Infinity);
            assert.ok(registry.getConfigSchema().properties?.fakeOnly);

            await registry.refresh();
            const ran = invocations();
            assert.ok(ran.includes('resource list --output-format json'));
            assert.ok(!ran.some(line => line.includes('--adapter')), 'adapters are not asked again within a day');
            assert.ok(!ran.some(line => line.startsWith('resource schema')), 'cached schemas are reused while the version is the same');
            assert.ok(registry.getResource('PSTest/Thing'), 'adapted resources survive a refresh that does not ask the adapter');
        });

        it('asks for a schema again when the resource version changes', async () => {
            process.env.FAKE_DSC_OSINFO_VERSION = '0.2.0';
            const { registry } = create();
            registry.start();
            await registry.refresh();
            delete process.env.FAKE_DSC_OSINFO_VERSION;
            assert.strictEqual(registry.getResource('Microsoft/OSInfo')?.version, '0.2.0');
            assert.ok(invocations().includes('resource schema --resource Microsoft/OSInfo --output-format json'));
        });

        it('asks the adapters again when a refresh is forced', async () => {
            const { registry } = create();
            registry.start();
            // The forced refresh is queued behind the one start() began; the promise covers both.
            await registry.refresh({ force: true });
            assert.ok(invocations().some(line => line.includes('--adapter Microsoft.Adapter/PowerShell')));
        });

        it('fetches the schema of an adapted resource on demand, once', async () => {
            const { registry } = create();
            registry.start();
            await registry.refresh();
            fs.rmSync(logFile, { force: true });

            await Promise.all([registry.ensureSchema('PSTest/NoSchema'), registry.ensureSchema('pstest/noschema')]);
            assert.strictEqual(registry.getResource('PSTest/NoSchema')?.schemaState, 'loaded');
            assert.deepStrictEqual(registry.getResource('PSTest/NoSchema')?.schema?.properties?.Ensure.enum, ['Present', 'Absent']);
            await registry.ensureSchema('PSTest/NoSchema');
            assert.strictEqual(invocations().filter(line => line.startsWith('resource schema')).length, 1);
        });

        it('probes dsc for types that are not in the listing', async () => {
            const { registry } = create();
            registry.start();
            await registry.refresh();
            fs.rmSync(logFile, { force: true });

            assert.strictEqual(await registry.probe('Late/Resource'), true);
            assert.strictEqual(registry.getResource('Late/Resource')?.schemaState, 'loaded');
            assert.strictEqual(await registry.probe('Missing/Resource'), false);
            assert.strictEqual(await registry.probe('Missing/Resource'), false);
            assert.strictEqual(await registry.probe('not a type'), false);
            assert.strictEqual(invocations().length, 2, 'each unknown type is asked about once');
        });

        it('falls back to the command line when the MCP server is not available', async () => {
            fs.rmSync(path.dirname(cacheFile), { recursive: true, force: true });
            const { registry } = create({ useMcp: true });
            await registry.refresh();
            assert.strictEqual(registry.getResource('Microsoft/OSInfo')?.schemaState, 'loaded');
        });

        it('uses dsc server over stdio when available', async () => {
            fs.rmSync(path.dirname(cacheFile), { recursive: true, force: true });
            process.env.FAKE_DSC_SERVER = '1';
            const { registry } = create({ useMcp: true });
            try {
                await registry.refresh();
                assert.strictEqual(registry.getResource('Microsoft/OSInfo')?.schemaState, 'loaded');
                assert.ok(invocations().some(line => line.endsWith('server')));
                assert.ok(!invocations().some(line => line.startsWith('resource schema --resource Microsoft/OSInfo')));
            } finally {
                delete process.env.FAKE_DSC_SERVER;
                registry.dispose();
            }
        });

        it('does not call types unknown when adapted resources are not discovered', async () => {
            fs.rmSync(path.dirname(cacheFile), { recursive: true, force: true });
            const { registry } = create({ adaptedResources: false });
            await registry.refresh();
            assert.strictEqual(registry.getStatus().state, 'ready');
            assert.strictEqual(registry.isReady(), false);
            assert.strictEqual(registry.getResource('PSTest/Thing'), undefined);
            assert.ok(!invocations().some(line => line.includes('--adapter')));
        });

        it('discovers everything again after the cache is cleared', async () => {
            const { registry } = create();
            registry.start();
            await registry.clearCache();
            assert.ok(registry.getResource('PSTest/Thing'));
            assert.ok(invocations().some(line => line.includes('--adapter')));
        });

        it('reports when dsc cannot be found', async () => {
            const locator = { find: () => undefined, getRoot: () => undefined, reset: () => undefined } as unknown as DscLocator;
            const registry = new ResourceRegistry(quiet, locator, new DscCli(locator, quiet), new PersistentCache(quiet, undefined), () => ({ useMcp: false, adaptedResources: true }));
            await registry.refresh();
            assert.strictEqual(registry.getStatus().state, 'notFound');
            assert.strictEqual(registry.isReady(), false);
            assert.ok(registry.getFunctions().length > 50, 'the bundled functions are still available');
        });
    });
});
