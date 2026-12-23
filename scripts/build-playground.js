#!/usr/bin/env node
/*
 * Builds the editor of the documentation site: the language server for a web
 * worker, and the page code that puts an editor in front of it.
 *
 *   node scripts/build-playground.js
 *
 * It writes two files to docs/assets/playground, next to the snapshot of
 * resources that scripts/capture-playground-snapshot.js takes:
 *
 *   server.worker.js   the server of src/server, as src/browser/server.ts starts it
 *   editor.js          playground/editor.js with CodeMirror
 *
 * The server is the same code that runs in VS Code. Only the modules that
 * start dsc or work with files are swapped for the ones in src/browser.
 */
const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');

const repo = path.resolve(__dirname, '..');
const src = path.join(repo, 'src');
const outDir = path.join(repo, 'docs', 'assets', 'playground');
const version = require(path.join(repo, 'package.json')).version;

const standIns = path.join(src, 'browser', 'standIns.ts');
const registry = path.join(src, 'browser', 'snapshotRegistry.ts');

/** A module of src, without its extension, and what the browser gets in its place. */
const REPLACED = new Map([
    ['discovery/dscCli', standIns],
    ['discovery/dscLocator', standIns],
    ['discovery/expressionEvaluator', standIns],
    ['discovery/mcpBridge', standIns],
    ['discovery/persistentCache', standIns],
    ['discovery/securityContext', standIns],
    ['discovery/resourceRegistry', registry],
    ['server/manifestWatcher', standIns],
    ['server/includeWatcher', standIns],
    ['server/documentLinks', standIns],
]);

/** What Node has and a browser doesn't. Nothing of it may be left in the server. */
const NODE_ONLY = ['fs', 'os', 'child_process', 'net', 'crypto', 'util', 'url', 'stream', 'events'];

const forBrowser = {
    name: 'dsc-for-browser',
    setup(build) {
        build.onResolve({ filter: /^\.{1,2}\// }, args => {
            const asked = path.relative(src, path.resolve(args.resolveDir, args.path)).replace(/\\/g, '/');
            const replacement = REPLACED.get(asked);
            // The stand-ins name the real modules for their types only, and those are gone by now.
            return replacement && args.importer !== replacement ? { path: replacement } : undefined;
        });
        build.onResolve({ filter: /^path$/ }, () => ({ path: standIns }));
        build.onResolve({ filter: new RegExp(`^(node:)?(${NODE_ONLY.join('|')})$`) }, args => ({
            errors: [{ text: `"${args.path}" is asked for by ${path.relative(repo, args.importer)}, which a browser can't run. Give that module a stand-in in src/browser.` }],
        }));
    },
};

function size(file) {
    return `${Math.round(fs.statSync(file).size / 1024)} kB`;
}

async function main() {
    fs.mkdirSync(outDir, { recursive: true });
    const common = {
        bundle: true,
        minify: true,
        platform: 'browser',
        target: 'es2020',
        legalComments: 'none',
        logLevel: 'warning',
    };

    const worker = path.join(outDir, 'server.worker.js');
    await esbuild.build({
        ...common,
        entryPoints: [path.join(src, 'browser', 'server.ts')],
        outfile: worker,
        format: 'iife',
        plugins: [forBrowser],
        define: { 'process.env.DSC_LANGUAGE_SERVER_VERSION': JSON.stringify(version) },
    });

    const editor = path.join(outDir, 'editor.js');
    await esbuild.build({
        ...common,
        entryPoints: [path.join(repo, 'playground', 'editor.js')],
        outfile: editor,
        format: 'esm',
    });

    console.log(`server.worker.js  ${size(worker)}`);
    console.log(`editor.js         ${size(editor)}`);
    if (!fs.existsSync(path.join(outDir, 'snapshot.json'))) {
        console.warn('There is no snapshot.json yet: take one with scripts/capture-playground-snapshot.js.');
    }
}

main().catch(error => {
    console.error(error.message || error);
    process.exit(1);
});
