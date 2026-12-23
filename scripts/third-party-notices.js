// Copyright (c) LibreDsc.
// Licensed under the MIT License.

// Writes THIRD-PARTY-NOTICES.txt: the license texts of the packages that ended up in the bundles.
// Their licenses ask for that in every copy, and the minified bundles contain none of it. What is
// in a bundle comes from out/meta.json, which esbuild writes, so the list can't fall behind.
//
//   node scripts/third-party-notices.js     for the VS Code extension, which has both bundles
//
// The npm package of the language server gets its own from scripts/prepare-server-package.js.

'use strict';

const fs = require('fs');
const path = require('path');

const FILE_NAME = 'THIRD-PARTY-NOTICES.txt';
const root = path.join(__dirname, '..');

/** The folders of the packages that code in a bundle comes from. */
function packageFolders(meta, bundles) {
    const folders = new Set();
    for (const bundle of bundles) {
        const output = meta.outputs[bundle];
        if (!output) {
            throw new Error(`out/meta.json doesn't describe ${bundle}. Build it first, for example with \`npm run compile\`.`);
        }
        for (const input of Object.keys(output.inputs)) {
            // Up to the last node_modules: a package can have packages of its own.
            const folder = /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(input);
            if (folder) {
                folders.add(folder[1]);
            }
        }
    }
    return [...folders];
}

/** The text of the notices for bundles, given as they are named in out/meta.json. */
function notices(meta, bundles, base = root) {
    const packages = new Map();
    for (const folder of packageFolders(meta, bundles)) {
        const directory = path.join(base, folder);
        const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf-8'));
        const files = fs.readdirSync(directory).filter(name => /^(licen[cs]e|copying|notice)/i.test(name)).sort();
        if (files.length === 0) {
            throw new Error(`${folder} has no license file. Find out what it asks for before it is published in a bundle.`);
        }
        const text = files.map(name => fs.readFileSync(path.join(directory, name), 'utf-8').replace(/\r\n/g, '\n').trim()).join('\n\n');
        // The same version can be installed in more than one place.
        packages.set(`${manifest.name} ${manifest.version}`, `${manifest.name} ${manifest.version} (${manifest.license})\n\n${text}`);
    }
    const rule = `\n\n${'-'.repeat(80)}\n\n`;
    const sections = [...packages.keys()].sort().map(name => packages.get(name));
    return ['This software contains code from the packages below, under their own licenses.', ...sections].join(rule) + '\n';
}

function readMeta() {
    const file = path.join(root, 'out', 'meta.json');
    if (!fs.existsSync(file)) {
        throw new Error('out/meta.json is missing. Build the bundles first, for example with `npm run compile`.');
    }
    return JSON.parse(fs.readFileSync(file, 'utf-8'));
}

module.exports = { FILE_NAME, notices, readMeta };

if (require.main === module) {
    fs.writeFileSync(path.join(root, FILE_NAME), notices(readMeta(), ['out/extension.js', 'out/server.js']));
    console.log(`Wrote ${FILE_NAME}`);
}
