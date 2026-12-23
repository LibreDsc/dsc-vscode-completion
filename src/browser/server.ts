// Copyright (c) LibreDsc.
// Licensed under the MIT License.

/**
 * Entry point of the DSC language server in a browser: the server of `src/server`, started in a web
 * worker and talking to the page over the worker's messages. It is what the editor on the
 * documentation site talks to.
 *
 * A browser can't start `dsc`, so the build (`scripts/build-playground.js`) puts the modules of this
 * folder in the place of the ones that do: the resources come from a snapshot that was taken with
 * `dsc` beforehand, and there are no files to read or watch.
 */

import { BrowserMessageReader, BrowserMessageWriter, ProposedFeatures, createConnection } from 'vscode-languageserver/browser';
import { DscLanguageServer } from '../server/languageServer';

/** The worker itself. Its type comes with the DOM library, which the rest of the code doesn't build with. */
declare const self: any;

const connection = createConnection(ProposedFeatures.all, new BrowserMessageReader(self), new BrowserMessageWriter(self));
new DscLanguageServer(connection).listen();
