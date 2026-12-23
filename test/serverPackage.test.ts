// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import * as assert from 'assert';
import * as fs from 'fs';
import { createRequire } from 'module';
import * as os from 'os';
import * as path from 'path';
import { after, before, describe, it } from 'mocha';

// The tests are started in the root of the repository; `npm run test:unit` finds them from there too.
const root = process.cwd();
const readJson = (...parts: string[]): Record<string, unknown> =>
    JSON.parse(fs.readFileSync(path.join(root, ...parts), 'utf-8')) as Record<string, unknown>;

// The language server is published to npm from server/, next to the VS Code extension that carries
// the same server. These checks keep the two from drifting apart.
describe('The npm package of the language server', () => {
    const extension = readJson('package.json');
    const server = readJson('server', 'package.json');

    it('has the version of the extension', () => {
        assert.strictEqual(server.version, extension.version, 'set both with ./build.ps1 -Version <version>');
    });

    it('provides the command dsc-language-server', () => {
        const bin = server.bin as Record<string, string>;
        assert.deepStrictEqual(Object.keys(bin), ['dsc-language-server']);
        const script = fs.readFileSync(path.join(root, 'server', bin['dsc-language-server']), 'utf-8');
        assert.ok(script.startsWith('#!/usr/bin/env node'), 'expected the command to say what runs it');
        assert.ok(script.includes("require('../lib/server.js')"));
    });

    it('ships the command and the bundled server, and nothing that has to be installed with it', () => {
        assert.deepStrictEqual(server.files, ['bin', 'lib', 'THIRD-PARTY-NOTICES.txt']);
        assert.strictEqual(server.dependencies, undefined);
        // A package in a scope is private unless it says otherwise.
        assert.deepStrictEqual(server.publishConfig, { access: 'public' });
    });

    it('asks for the Node.js version the tests run on', () => {
        const wanted = /^>=(\d+)$/.exec((server.engines as Record<string, string>).node);
        assert.ok(wanted, 'expected engines.node of the form >=<major>');
        assert.ok(Number(process.versions.node.split('.')[0]) >= Number(wanted[1]), `the tests run on Node.js ${process.versions.node}`);
    });

    it('is left out of the VS Code extension, which has its own copy of the server', () => {
        const ignored = fs.readFileSync(path.join(root, '.vscodeignore'), 'utf-8').split(/\r?\n/);
        assert.ok(ignored.includes('server/**'));
        assert.ok(ignored.includes('docs/**'));
    });
});

describe('The licenses of the packages in a bundle', () => {
    interface Meta { outputs: Record<string, { inputs: Record<string, unknown> }> }
    const { notices } = createRequire(path.join(root, 'package.json'))('./scripts/third-party-notices.js') as { notices(meta: Meta, bundles: string[], base?: string): string };
    const bundleOf = (...inputs: string[]): Meta => ({ outputs: { 'out/a.js': { inputs: Object.fromEntries(inputs.map(input => [input, {}])) } } });
    let base: string;

    const install = (folder: string, name: string, version: string, license?: [string, string]): void => {
        fs.mkdirSync(path.join(base, folder), { recursive: true });
        fs.writeFileSync(path.join(base, folder, 'package.json'), JSON.stringify({ name, version, license: 'MIT' }));
        if (license) {
            fs.writeFileSync(path.join(base, folder, license[0]), license[1]);
        }
    };

    before(() => {
        base = fs.mkdtempSync(path.join(os.tmpdir(), 'dsc-notices-test-'));
        install('node_modules/one', 'one', '1.0.0', ['LICENSE', 'Copyright One\r\nTerms']);
        install('node_modules/@scope/two', '@scope/two', '2.0.0', ['License.txt', 'Copyright Two']);
        install('node_modules/one/node_modules/three', 'three', '3.0.0', ['license', 'Copyright Three']);
        install('node_modules/unused', 'unused', '4.0.0', ['LICENSE', 'Copyright Unused']);
        install('node_modules/bare', 'bare', '5.0.0');
    });

    after(() => fs.rmSync(base, { recursive: true, force: true }));

    it('are all there, also of a package inside another one, and no others', () => {
        const text = notices(
            bundleOf('src/a.ts', 'node_modules/one/index.js', 'node_modules/one/lib/x.js', 'node_modules/@scope/two/x.js', 'node_modules/one/node_modules/three/x.js'),
            ['out/a.js'],
            base,
        );
        for (const expected of ['one 1.0.0 (MIT)', 'Copyright One\nTerms', '@scope/two 2.0.0 (MIT)', 'Copyright Two', 'three 3.0.0 (MIT)', 'Copyright Three']) {
            assert.ok(text.includes(expected), `expected ${expected} in ${text}`);
        }
        assert.strictEqual(text.split('Copyright One').length, 2, 'expected every package once');
        assert.ok(!text.includes('Unused'));
    });

    it('stop the build when one is missing, or when the bundle is not known', () => {
        assert.throws(() => notices(bundleOf('node_modules/bare/index.js'), ['out/a.js'], base), /node_modules\/bare has no license file/);
        assert.throws(() => notices(bundleOf(), ['out/b.js'], base), /doesn't describe out\/b\.js/);
    });
});
