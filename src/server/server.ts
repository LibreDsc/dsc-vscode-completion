// Copyright (c) LibreDsc.
// Licensed under the MIT License.

/**
 * Entry point of the DSC language server. How the client talks to it comes from the command line:
 * `--node-ipc` (what the VS Code extension uses), `--stdio` or `--socket=<port>`.
 */

import { ProposedFeatures, createConnection } from 'vscode-languageserver/node';
import { DscLanguageServer } from './languageServer';

new DscLanguageServer(createConnection(ProposedFeatures.all)).listen();
