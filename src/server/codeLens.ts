// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import { CodeLens, CodeLensParams, Range } from 'vscode-languageserver';
import { buildModel } from '../language/docModel';
import { isExpression } from '../language/expressions';
import { findPair, isSeq, parse, rangeOf } from '../language/yamlDoc';
import { ServerContext, isDscTextDocument, isJsonTextDocument } from './context';

function atLine(line: number): Range {
    return { start: { line, character: 0 }, end: { line, character: 0 } };
}

/**
 * The run commands above the document and the state commands above each instance. The lenses
 * point at commands of the client, so they are only sent to a client that said it has them.
 */
export function provideCodeLenses(ctx: ServerContext, params: CodeLensParams): CodeLens[] {
    const document = ctx.documents.get(params.textDocument.uri);
    if (!document || !isDscTextDocument(document) || !ctx.options().runCommands || !ctx.settings().codeLens) {
        return [];
    }
    const parsed = parse(document.getText(), isJsonTextDocument(document));
    const resources = findPair(parsed.doc.contents, 'resources');
    if (!resources || !isSeq(resources.value)) {
        return [];
    }

    const lenses: CodeLens[] = [];
    const top = atLine(0);
    const documentCommands: [string, string, string][] = [
        ['Get', 'dsc.config.get', 'Read the current state of every instance (dsc config get)'],
        ['Test', 'dsc.config.test', 'Compare the current state with the document (dsc config test)'],
        ['What-if', 'dsc.config.whatIf', 'Show what applying the document would change (dsc config set --what-if)'],
        ['Apply', 'dsc.config.set', 'Apply the document to this computer (dsc config set)'],
    ];
    // Which commands there are depends on the dsc that discovery found.
    if (ctx.registry.getStatus().canResolve) {
        documentCommands.unshift(['Resolve', 'dsc.config.resolve', 'Show the document with parameters, expressions, copy loops and includes worked out (dsc config resolve)']);
    }
    for (const [title, command, tooltip] of documentCommands) {
        lenses.push({ range: top, command: { title, command, tooltip, arguments: [document.uri] } });
    }

    for (const instance of buildModel(parsed, ctx.registry).instances) {
        // Nested instances and instances with a computed type can't be run on their own.
        if (instance.scopePath.length !== 1 || !instance.type || isExpression(instance.type)) {
            continue;
        }
        const start = rangeOf(instance.map)?.start;
        if (start === undefined) {
            continue;
        }
        const range = atLine(document.positionAt(start).line);
        lenses.push({ range, command: { title: 'Get state', tooltip: 'Read the current state of this instance', command: 'dsc.instance.showState', arguments: [document.uri, instance.path] } });
        lenses.push({ range, command: { title: 'Insert current state', tooltip: 'Replace the properties of this instance with its current state', command: 'dsc.instance.insertState', arguments: [document.uri, instance.path] } });
    }
    return lenses;
}
