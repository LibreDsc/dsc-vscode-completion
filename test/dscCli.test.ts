// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { after, before, describe, it } from 'mocha';
import { DscCli } from '../src/discovery/dscCli';
import { DscLocator } from '../src/discovery/dscLocator';
import { PersistentCache } from '../src/discovery/persistentCache';
import { ResourceRegistry } from '../src/discovery/resourceRegistry';
import { JsonSchema, Log } from '../src/types';

const quiet: Log = { trace: () => undefined, debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined };
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

// Node stands in for dsc here: it is an executable that is there on every platform.
describe('Stopping dsc processes', function () {
    this.timeout(20000);

    const HANG = ['-e', 'setTimeout(() => undefined, 60000)'];

    it('stops the processes that are still running and waits for them', async () => {
        const cli = new DscCli({ find: () => process.execPath }, quiet);
        const first = cli.run(HANG);
        const second = cli.run(HANG);
        await sleep(300);

        const started = Date.now();
        await cli.dispose();
        assert.ok(Date.now() - started < 5000, 'expected the processes to be stopped, not waited out');
        const results = await Promise.all([first, second]);
        assert.ok(results.every(result => result.code !== 0), 'expected both processes to have been stopped');
    });

    it('starts nothing once it was disposed', async () => {
        const cli = new DscCli({ find: () => process.execPath }, quiet);
        await cli.dispose();
        await assert.rejects(cli.run(['-e', '']), /Cancelled/);
    });

    it('logs the arguments it is told to show, and hands the real ones to the process as they are', async () => {
        const logged: string[] = [];
        const cli = new DscCli({ find: () => process.execPath }, { ...quiet, debug: message => logged.push(message) });
        const parameters = '{"parameters":{"apiKey":"p@ss \\"w0rd\\" & more","path":"C:\\\\temp\\\\"}}';
        const result = await cli.run(
            ['-e', 'process.stdout.write(process.argv[2])', '--', '--parameters', parameters],
            { shownArgs: ['--parameters', '{"parameters":{"apiKey":"***"}}'] },
        );
        assert.strictEqual(result.stdout, parameters);
        assert.deepStrictEqual(JSON.parse(result.stdout), { parameters: { apiKey: 'p@ss "w0rd" & more', path: 'C:\\temp\\' } });
        assert.deepStrictEqual(logged, ['Running: dsc --parameters {"parameters":{"apiKey":"***"}}']);
        await cli.dispose();
    });

    it('leaves a process that ended by itself alone', async () => {
        const cli = new DscCli({ find: () => process.execPath }, quiet);
        const result = await cli.run(['-e', 'process.stdout.write("done")']);
        assert.strictEqual(result.stdout, 'done');
        await cli.dispose();
    });
});

describe('Waiting for what a run needs', function () {
    this.timeout(20000);

    let directory: string;

    before(() => {
        directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dsc-settle-test-'));
    });

    after(() => {
        fs.rmSync(directory, { recursive: true, force: true });
    });

    /** A registry whose dsc answers when the test says so. */
    function create(name: string): { registry: ResourceRegistry; list: (resources: unknown[] | undefined) => void; asked: string[] } {
        let list!: (resources: unknown[] | undefined) => void;
        const listing = new Promise<unknown[] | undefined>(resolve => {
            list = resolve;
        });
        const asked: string[] = [];
        const cli = {
            version: () => Promise.resolve('3.9.0-test'),
            listResources: () => listing,
            listFunctions: () => Promise.resolve(undefined),
            configSchema: () => Promise.resolve(undefined),
            supportsConfigResolve: () => Promise.resolve(true),
            resourceSchema: async (type: string): Promise<JsonSchema | undefined> => {
                asked.push(type);
                await sleep(100);
                return type === 'Test/Echo' ? { type: 'object', properties: { output: { type: 'string' } } } : undefined;
            },
        } as unknown as DscCli;
        const locator = new DscLocator(quiet, () => process.execPath);
        const cache = new PersistentCache(quiet, path.join(directory, name, 'cache.json'));
        const registry = new ResourceRegistry(quiet, locator, cli, cache, () => ({ useMcp: false, adaptedResources: false }));
        return { registry, list, asked };
    }

    it('waits for dsc to list its resources and for the schema of the types that were asked for', async () => {
        const { registry, list, asked } = create('listing');
        registry.start();
        let settled = false;
        const settling = registry.settle(['test/echo', 'Not/Installed']).then(() => {
            settled = true;
        });
        await sleep(200);
        assert.strictEqual(settled, false, 'expected to wait for the listing');
        assert.strictEqual(registry.getResource('Test/Echo'), undefined);

        list([{ type: 'Test/Echo', kind: 'resource', version: '1.0.0' }, { type: 'Test/Other', kind: 'resource', version: '1.0.0' }]);
        await settling;
        const echo = registry.getResource('Test/Echo');
        assert.strictEqual(echo?.schemaState, 'loaded');
        assert.deepStrictEqual(Object.keys(echo?.schema?.properties ?? {}), ['output']);
        assert.ok(asked.includes('Test/Echo'));
        assert.strictEqual(registry.getResource('Not/Installed'), undefined);
        registry.dispose();
    });

    it('does not wait forever when dsc fails to list its resources', async () => {
        const { registry, list } = create('failing');
        registry.start();
        const settling = registry.settle(['Test/Echo']);
        list(undefined);
        await settling;
        assert.strictEqual(registry.getStatus().state, 'error');
        registry.dispose();
    });

    it('answers at once when nothing is under way', async () => {
        const { registry } = create('idle');
        await registry.settle(['Test/Echo']);
        assert.strictEqual(registry.getResource('Test/Echo'), undefined);
        registry.dispose();
    });
});
