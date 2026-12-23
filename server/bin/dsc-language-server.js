#!/usr/bin/env node
// Copyright (c) LibreDsc.
// Licensed under the MIT License.

'use strict';

// The command `dsc-language-server`. The server itself is the bundle in ../lib, the same file the
// VS Code extension carries; it is copied there when the package is built. The bundle doesn't know
// which package it was published in, so the version comes from here.
process.env.DSC_LANGUAGE_SERVER_VERSION = require('../package.json').version;

require('../lib/server.js');
