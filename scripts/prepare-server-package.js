// Copyright (c) LibreDsc.
// Licensed under the MIT License.

// Puts what the npm package of the language server needs into server/: the bundled server, the
// license and the licenses of the packages in the bundle. Run it after the bundle was built (`npm run package:server` does both). It refuses to
// go on when the package and the extension don't have the same version, because the two are
// released together.

'use strict';

const fs = require('fs');
const path = require('path');
const { FILE_NAME, notices, readMeta } = require('./third-party-notices');

const root = path.join(__dirname, '..');
const server = path.join(root, 'server');
const bundle = path.join(root, 'out', 'server.js');

const extensionVersion = require(path.join(root, 'package.json')).version;
const serverVersion = require(path.join(server, 'package.json')).version;
if (extensionVersion !== serverVersion) {
    console.error(`server/package.json has version ${serverVersion} and package.json has ${extensionVersion}. Set both with './build.ps1 -Version <version>'.`);
    process.exit(1);
}
if (!fs.existsSync(bundle)) {
    console.error('out/server.js is missing. Build it first, for example with `npm run compile`.');
    process.exit(1);
}

fs.mkdirSync(path.join(server, 'lib'), { recursive: true });
fs.copyFileSync(bundle, path.join(server, 'lib', 'server.js'));
fs.copyFileSync(path.join(root, 'LICENSE'), path.join(server, 'LICENSE'));
fs.writeFileSync(path.join(server, FILE_NAME), notices(readMeta(), ['out/server.js']));

const size = Math.round(fs.statSync(bundle).size / 1024);
console.log(`Prepared @libredsc/dsc-language-server ${serverVersion} in server/ (server.js, ${size} kB)`);
