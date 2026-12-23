// Copyright (c) LibreDsc.
// Licensed under the MIT License.

/**
 * Entry point of the DSC language server. How the client talks to it comes from the command line:
 * `--stdio` (what an editor or agent that starts the server as a command uses), `--node-ipc`
 * (what the VS Code extension uses), `--socket=<port>` or `--pipe=<name>`. Whichever it is, the
 * server behaves the same.
 */

import { ProposedFeatures, createConnection } from 'vscode-languageserver/node';
import { DscLanguageServer } from './languageServer';

const USAGE = [
    'Language server for Microsoft DSC configuration documents.',
    '',
    'Usage: dsc-language-server <transport>',
    '',
    '  --stdio            talk over standard input and output',
    '  --node-ipc         talk over the Node.js channel to the process that started the server',
    '  --socket=<port>    talk over a socket',
    '  --pipe=<name>      talk over a named pipe',
    '  --version          show the version',
    '  --help             show this text',
    '',
].join('\n');

const args = process.argv.slice(2);
const TRANSPORTS = ['--stdio', '--node-ipc', '--socket', '--pipe'];

if (args.includes('--help') || args.includes('-h')) {
    process.stdout.write(USAGE);
    process.exit(0);
}
if (args.includes('--version') || args.includes('-v')) {
    // Set by the `dsc-language-server` command; the copy inside the VS Code extension has the version of the extension.
    process.stdout.write(`${process.env.DSC_LANGUAGE_SERVER_VERSION ?? 'unknown'}\n`);
    process.exit(0);
}
if (!args.some(arg => TRANSPORTS.some(transport => arg === transport || arg.startsWith(`${transport}=`)))) {
    // Standard output belongs to the protocol once a client is there, so this goes to standard error.
    process.stderr.write(`No transport was given.\n\n${USAGE}`);
    process.exit(1);
}

new DscLanguageServer(createConnection(ProposedFeatures.all)).listen();
