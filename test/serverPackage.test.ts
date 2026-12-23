// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { describe, it } from 'mocha';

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
        assert.deepStrictEqual(server.files, ['bin', 'lib']);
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
