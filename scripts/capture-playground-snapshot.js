#!/usr/bin/env node
/*
 * Takes the snapshot of resources that the editor on the documentation site
 * works with. A browser can't start dsc, so what dsc knows is written down
 * once, here, and read by the language server in the browser.
 *
 *   npm run compile
 *   node scripts/capture-playground-snapshot.js --resources C:\path\to\dsc
 *
 * The folder has dsc and its resources. The language server (out/server.js) is
 * started the way an editor starts it, with dsc from that folder,
 * DSC_RESOURCE_PATH set to it, a PATH with nothing but that folder and
 * Windows, and an empty folder for what it remembers. When discovery is done,
 * what the server remembered is the snapshot.
 *
 * Kept: the resources whose manifest is in that folder, with their schemas,
 * the functions and the schema of a configuration document. Left out: the
 * resources that only test dsc itself, and every path of this computer.
 *
 * The result is docs/assets/playground/snapshot.json, which is committed.
 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { StreamMessageReader, StreamMessageWriter, createProtocolConnection } = require('vscode-languageserver/node');

const repo = path.resolve(__dirname, '..');
const server = path.join(repo, 'out', 'server.js');
const outFile = path.join(repo, 'docs', 'assets', 'playground', 'snapshot.json');

/** Resources that come with a build of dsc to test dsc, and mean nothing to a reader. */
const TEST_RESOURCES = /^(test|adapted|psadaptedtestclassresource)\//i;
const TIMEOUT_MS = 10 * 60 * 1000;

function readArguments(argv) {
    let resources = process.env.DSC_DOCS_RESOURCES;
    for (let index = 0; index < argv.length; index++) {
        if (argv[index] === '--resources') {
            resources = argv[++index];
        } else if (argv[index].startsWith('--resources=')) {
            resources = argv[index].slice('--resources='.length);
        }
    }
    if (!resources) {
        throw new Error('Name the folder that has dsc and its resources: --resources <folder>');
    }
    return path.resolve(resources);
}

/** The environment in which dsc sees the resources of one folder only. */
function isolatedEnvironment(folder, work) {
    const env = { ...process.env, DSC_RESOURCE_PATH: folder };
    const set = (name, value) => {
        // Windows takes the name in any case; there must not be a second one.
        for (const key of Object.keys(env)) {
            if (key.toUpperCase() === name) {
                delete env[key];
            }
        }
        env[name] = value;
    };
    if (process.platform === 'win32') {
        const windows = process.env.SystemRoot || 'C:\\Windows';
        set('PATH', [folder, path.join(windows, 'System32'), windows, path.join(windows, 'System32', 'WindowsPowerShell', 'v1.0')].join(';'));
        set('LOCALAPPDATA', path.join(work, 'localappdata'));
        fs.mkdirSync(env.LOCALAPPDATA, { recursive: true });
    } else {
        set('PATH', [folder, '/usr/bin', '/bin'].join(':'));
        set('HOME', path.join(work, 'home'));
        fs.mkdirSync(env.HOME, { recursive: true });
    }
    return env;
}

/** Where the server keeps what it found, in the environment it was started with. */
function cacheFile(env) {
    const directory = process.platform === 'win32' ? path.join(env.LOCALAPPDATA, 'dsc') : path.join(env.HOME, '.dsc');
    return path.join(directory, 'vscode-completion-cache.json');
}

/** Starts the server, lets it discover, and returns what it wrote to its cache. */
async function discover(folder, work) {
    const exe = path.join(folder, process.platform === 'win32' ? 'dsc.exe' : 'dsc');
    if (!fs.existsSync(exe)) {
        throw new Error(`There is no dsc in ${folder}.`);
    }
    const env = isolatedEnvironment(folder, work);
    const workspace = path.join(work, 'workspace');
    fs.mkdirSync(workspace, { recursive: true });

    // dsc is started from the workspace, so what it leaves behind stays out of the repository.
    const child = spawn(process.execPath, [server, '--stdio'], { env, cwd: workspace, stdio: ['pipe', 'pipe', 'inherit'] });
    const connection = createProtocolConnection(new StreamMessageReader(child.stdout), new StreamMessageWriter(child.stdin));
    connection.listen();

    try {
        const done = new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('Discovery took too long.')), TIMEOUT_MS);
            let last;
            connection.onNotification('dsc/status', status => {
                const line = `${status.state}${status.activity ? `: ${status.activity}` : ''} (${status.resourceCount} resources)`;
                if (line !== last) {
                    console.log(`  ${line}`);
                    last = line;
                }
                if (status.state === 'notFound' || status.state === 'error') {
                    clearTimeout(timer);
                    reject(new Error(status.error || `dsc was not found in ${folder}.`));
                } else if (status.state === 'ready' && !status.activity && status.lastRefresh) {
                    clearTimeout(timer);
                    resolve();
                }
            });
        });

        await connection.sendRequest('initialize', {
            processId: process.pid,
            rootUri: null,
            capabilities: {},
            initializationOptions: { settings: { path: exe, discovery: { adaptedResources: false } } },
        });
        await connection.sendNotification('initialized', {});
        // The server starts dsc when the first configuration document is opened.
        await connection.sendNotification('textDocument/didOpen', {
            textDocument: {
                uri: `file:///${workspace.replace(/\\/g, '/')}/snapshot.dsc.yaml`,
                languageId: 'yaml',
                version: 1,
                text: '$schema: https://aka.ms/dsc/schemas/v3/bundled/config/document.json\nresources: []\n',
            },
        });
        await done;
        await connection.sendRequest('shutdown');
        await connection.sendNotification('exit');
    } finally {
        connection.dispose();
        child.kill();
    }
    return JSON.parse(fs.readFileSync(cacheFile(env), 'utf8'));
}

function isInside(folder, directory) {
    const relative = path.relative(folder, directory);
    return !relative.startsWith('..') && !path.isAbsolute(relative);
}

/** The part of what the server found that goes to the site. */
function toSnapshot(cache, folder) {
    const resources = {};
    const skipped = { elsewhere: [], test: [], noSchema: [] };
    for (const [key, resource] of Object.entries(cache.resources).sort(([a], [b]) => a.localeCompare(b))) {
        if (TEST_RESOURCES.test(resource.type)) {
            skipped.test.push(resource.type);
        } else if (!resource.directory || !isInside(folder, resource.directory)) {
            // Found through something else on this computer: an installed app, for one.
            skipped.elsewhere.push(resource.type);
        } else {
            if (!resource.schema) {
                skipped.noSchema.push(resource.type);
            }
            // The folder of the manifest is a path of this computer.
            const { directory: _directory, ...rest } = resource;
            resources[key] = rest;
        }
    }
    return {
        snapshot: {
            dscVersion: cache.dscVersion,
            resources,
            functions: cache.functions,
            configSchema: cache.configSchema,
        },
        skipped,
    };
}

async function main() {
    if (!fs.existsSync(server)) {
        throw new Error('out/server.js is missing. Run "npm run compile" first.');
    }
    const folder = readArguments(process.argv.slice(2));
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'dsc-playground-snapshot-'));
    try {
        console.log(`dsc and its resources: ${folder}`);
        const cache = await discover(folder, work);
        const { snapshot, skipped } = toSnapshot(cache, folder);
        const text = JSON.stringify(snapshot);

        // Nothing of this computer may go to the site.
        // The name of the account is looked for as part of a path: on its own it can be a word
        // that a description uses, such as "Administrator".
        const personal = [os.homedir(), folder, os.tmpdir(), os.hostname()].filter(value => value && value.length > 3);
        for (const value of personal) {
            for (const form of [value, value.replace(/\\/g, '\\\\'), value.replace(/\\/g, '/')]) {
                const found = text.toLowerCase().indexOf(form.toLowerCase());
                if (found >= 0) {
                    const around = text.slice(Math.max(0, found - 60), found + form.length + 60);
                    throw new Error(`The snapshot has "${value}" in it, here: …${around}…\nNothing was written.`);
                }
            }
        }

        fs.mkdirSync(path.dirname(outFile), { recursive: true });
        fs.writeFileSync(outFile, text);
        const types = Object.values(snapshot.resources).map(resource => resource.type);
        console.log(`dsc ${snapshot.dscVersion}: ${types.length} resources, ${(snapshot.functions || []).length} functions`);
        console.log(`  left out, tests of dsc itself: ${skipped.test.length}`);
        console.log(`  left out, found outside the folder: ${skipped.elsewhere.join(', ') || 'none'}`);
        console.log(`  kept without a schema: ${skipped.noSchema.join(', ') || 'none'}`);
        console.log(`${path.relative(repo, outFile)}  ${Math.round(text.length / 1024)} kB`);
    } finally {
        try {
            fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
        } catch {
            console.warn(`Could not remove ${work}`);
        }
    }
}

main().catch(error => {
    console.error(error.message || error);
    process.exit(1);
});
