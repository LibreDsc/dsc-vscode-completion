// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import * as assert from 'assert';
import { ChildProcess, spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { after, before, describe, it } from 'mocha';
import {
    ClientCapabilities,
    CodeAction,
    CodeLens,
    CompletionItem,
    Diagnostic,
    DocumentLink,
    Hover,
    InitializeResult,
    MarkupContent,
    ProtocolConnection,
    PublishDiagnosticsParams,
    SemanticTokens,
    SignatureHelp,
    StreamMessageReader,
    StreamMessageWriter,
    TextDocumentEdit,
    TextEdit,
    createProtocolConnection,
} from 'vscode-languageserver/node';
import { URI } from 'vscode-uri';
import {
    DscInitializationOptions,
    RUN_CONTEXT_REQUEST,
    RunContextResult,
    SERVER_COMMANDS,
    STATUS_NOTIFICATION,
    ServerStatus,
} from '../src/protocol';

// These tests start the language server as its own process and talk to it over standard input and
// output, the way an editor other than VS Code does.

const SERVER_ENTRY = path.join(__dirname, '..', 'src', 'server', 'server.ts');

interface Waiter<T> {
    matches: (value: T) => boolean;
    resolve: (value: T) => void;
}

/**
 * What the client of most tests says it can do: no more than taking a quick fix with its edit, and
 * sending back what came with a problem. No snippets, no Markdown, and it can't be asked for settings.
 */
const MINIMAL: ClientCapabilities = {
    textDocument: {
        publishDiagnostics: { dataSupport: true },
        codeAction: { codeActionLiteralSupport: { codeActionKind: { valueSet: ['quickfix'] } } },
    },
};

/** A language client that is just enough to test the server with. */
class TestClient {
    private readonly process: ChildProcess;
    private readonly connection: ProtocolConnection;
    private readonly diagnostics = new Map<string, PublishDiagnosticsParams>();
    private readonly diagnosticWaiters: Waiter<PublishDiagnosticsParams>[] = [];
    private readonly statusWaiters: Waiter<ServerStatus>[] = [];
    private readonly versions = new Map<string, number>();
    readonly protocolErrors: string[] = [];
    readonly logs: string[] = [];
    /** What the client answers when the server asks for the `dsc` settings. */
    configuration: unknown = null;
    /** Milliseconds the client takes to answer that. */
    configurationDelay = 0;
    configurationRequests = 0;
    status: ServerStatus | undefined;
    initializeResult!: InitializeResult;

    /**
     * @param home A directory that stands in for the user's home, so that the server reads and
     * writes its cache there and not in the real one.
     */
    constructor(home: string) {
        // Without PATH the server finds no dsc of its own; a test that wants one sets `dsc.path`.
        const overrides: Record<string, string> = { PATH: home, HOME: home, USERPROFILE: home, LocalAppData: home, TS_NODE_TRANSPILE_ONLY: '1' };
        // Windows ignores the case of a variable name, so the real ones are dropped whatever their case.
        const replaced = new Set(Object.keys(overrides).map(key => key.toLowerCase()));
        const env: NodeJS.ProcessEnv = {};
        for (const [key, value] of Object.entries(process.env)) {
            if (!replaced.has(key.toLowerCase())) {
                env[key] = value;
            }
        }
        Object.assign(env, overrides);

        this.process = spawn(process.execPath, ['--require', 'ts-node/register', SERVER_ENTRY, '--stdio'], {
            cwd: path.join(__dirname, '..'),
            env,
            stdio: ['pipe', 'pipe', 'pipe'],
        });
        this.process.stderr?.on('data', (chunk: Buffer) => this.logs.push(chunk.toString('utf-8')));

        const reader = new StreamMessageReader(this.process.stdout!);
        const writer = new StreamMessageWriter(this.process.stdin!);
        // Anything on standard output that isn't the protocol shows up here.
        reader.onError(error => this.protocolErrors.push(String(error)));
        this.connection = createProtocolConnection(reader, writer);
        this.connection.onNotification('textDocument/publishDiagnostics', (params: PublishDiagnosticsParams) => {
            this.diagnostics.set(params.uri, params);
            for (const waiter of [...this.diagnosticWaiters]) {
                if (waiter.matches(params)) {
                    this.diagnosticWaiters.splice(this.diagnosticWaiters.indexOf(waiter), 1);
                    waiter.resolve(params);
                }
            }
        });
        this.connection.onNotification(STATUS_NOTIFICATION, (status: ServerStatus) => {
            this.status = status;
            for (const waiter of [...this.statusWaiters]) {
                if (waiter.matches(status)) {
                    this.statusWaiters.splice(this.statusWaiters.indexOf(waiter), 1);
                    waiter.resolve(status);
                }
            }
        });
        this.connection.onNotification('window/logMessage', (params: { message: string }) => {
            this.logs.push(params.message);
        });
        // The server may ask to register for notifications or to redraw; a simple client says yes.
        this.connection.onRequest('client/registerCapability', () => null);
        this.connection.onRequest('workspace/configuration', async (params: { items: unknown[] }) => {
            this.configurationRequests++;
            await new Promise(resolve => setTimeout(resolve, this.configurationDelay));
            return params.items.map(() => this.configuration);
        });
        this.connection.onRequest('workspace/semanticTokens/refresh', () => null);
        this.connection.onRequest('workspace/codeLens/refresh', () => null);
        this.connection.listen();
    }

    /** @param capabilities What the client says it can do. */
    async initialize(options: DscInitializationOptions = {}, capabilities: ClientCapabilities = MINIMAL): Promise<InitializeResult> {
        this.initializeResult = await this.connection.sendRequest('initialize', {
            processId: process.pid,
            rootUri: null,
            capabilities,
            initializationOptions: options,
        }) as InitializeResult;
        await this.connection.sendNotification('initialized', {});
        return this.initializeResult;
    }

    notify(method: string, params: unknown): void {
        void this.connection.sendNotification(method, params);
    }

    open(uri: string, languageId: string, text: string): void {
        this.versions.set(uri, 1);
        void this.connection.sendNotification('textDocument/didOpen', { textDocument: { uri, languageId, version: 1, text } });
    }

    replace(uri: string, text: string): void {
        const version = (this.versions.get(uri) ?? 1) + 1;
        this.versions.set(uri, version);
        void this.connection.sendNotification('textDocument/didChange', { textDocument: { uri, version }, contentChanges: [{ text }] });
    }

    close(uri: string): void {
        void this.connection.sendNotification('textDocument/didClose', { textDocument: { uri } });
    }

    /** The problems of a document, as soon as a report arrives that `matches`. A report that is already in counts. */
    waitForDiagnostics(uri: string, matches: (params: PublishDiagnosticsParams) => boolean = () => true): Promise<Diagnostic[]> {
        const test = (params: PublishDiagnosticsParams): boolean => params.uri === uri && matches(params);
        const known = this.diagnostics.get(uri);
        if (known && test(known)) {
            return Promise.resolve(known.diagnostics);
        }
        return new Promise(resolve => {
            this.diagnosticWaiters.push({ matches: test, resolve: params => resolve(params.diagnostics) });
        });
    }

    reportedDiagnostics(uri: string): Diagnostic[] | undefined {
        return this.diagnostics.get(uri)?.diagnostics;
    }

    waitForStatus(matches: (status: ServerStatus) => boolean): Promise<ServerStatus> {
        if (this.status && matches(this.status)) {
            return Promise.resolve(this.status);
        }
        return new Promise(resolve => {
            this.statusWaiters.push({ matches, resolve });
        });
    }

    request<T>(method: string, params: unknown): Promise<T> {
        return this.connection.sendRequest(method, params) as Promise<T>;
    }

    async stop(): Promise<void> {
        const exited = new Promise<void>(resolve => this.process.once('exit', () => resolve()));
        try {
            await this.connection.sendRequest('shutdown');
            await this.connection.sendNotification('exit');
        } catch {
            // Already gone.
        }
        const timer = setTimeout(() => this.process.kill(), 5000);
        await exited;
        clearTimeout(timer);
        this.connection.dispose();
    }
}

/** The position right after the first occurrence of `marker` in `text`. */
function positionAfter(text: string, marker: string): { line: number; character: number } {
    const index = text.indexOf(marker);
    assert.ok(index >= 0, `'${marker}' is not in the document`);
    const before = text.slice(0, index + marker.length).split('\n');
    return { line: before.length - 1, character: before[before.length - 1].length };
}

/** A document after a suggestion was accepted, in a client that puts the text in as it is. */
function acceptLiterally(text: string, item: CompletionItem): string {
    const { range, newText } = item.textEdit as TextEdit;
    const lines = text.split('\n');
    const line = lines[range.start.line];
    lines[range.start.line] = line.slice(0, range.start.character) + newText + line.slice(range.end.character);
    return lines.join('\n');
}

function markdownOf(value: unknown): string {
    return typeof value === 'string' ? value : (value as MarkupContent).value;
}

const DOCUMENT = [
    '$schema: https://aka.ms/dsc/schemas/v3/bundled/config/document.json',
    'parameters:',
    '  environment:',
    '    type: string',
    'variables:',
    '  unused: 1',
    'resources:',
    '  - name: Greeting',
    '    type: Microsoft.DSC.Debug/Echo',
    '    properties:',
    "      output: \"[concat('web-', parameters('environment'))]\"",
    '  - name: Broken',
    '    type: Microsoft.DSC.Debug/Echo',
    '    properties:',
    "      output: \"[notAFunction('x')]\"",
    '',
].join('\n');

/** The same text as somebody else's file: it says it follows another schema. */
const OTHER_DOCUMENT = DOCUMENT.replace('https://aka.ms/dsc/schemas/v3/bundled/config/document.json', 'https://example.com/schemas/inventory.json');

describe('Language server over standard input and output', function () {
    // The server is started through ts-node; give slow machines room.
    this.timeout(60000);

    let home: string;
    let client: TestClient;
    const uri = (name: string): string => URI.file(path.join(home, name)).toString();

    before(async () => {
        home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsc-server-test-'));
        client = new TestClient(home);
        await client.initialize();
    });

    after(async () => {
        await client.stop();
        fs.rmSync(home, { recursive: true, force: true });
    });

    it('says what it can do, without code lenses for a client that has no run commands', () => {
        const capabilities = client.initializeResult.capabilities;
        assert.ok(capabilities.completionProvider?.triggerCharacters?.includes('['));
        assert.strictEqual(capabilities.hoverProvider, true);
        assert.deepStrictEqual(capabilities.signatureHelpProvider?.triggerCharacters, ['(', ',']);
        assert.ok(capabilities.codeActionProvider);
        assert.ok(capabilities.documentLinkProvider);
        assert.ok(capabilities.semanticTokensProvider);
        assert.deepStrictEqual(capabilities.executeCommandProvider?.commands, [SERVER_COMMANDS.refresh, SERVER_COMMANDS.clearCache]);
        assert.strictEqual(capabilities.codeLensProvider, undefined);
        assert.strictEqual(capabilities.positionEncoding, 'utf-16');
        // The names every editor knows, and none of the server's own.
        const types = capabilities.semanticTokensProvider!.legend.tokenTypes;
        for (const type of ['function', 'namespace', 'property', 'operator']) {
            assert.ok(types.includes(type), `expected ${type} in ${JSON.stringify(types)}`);
        }
        assert.deepStrictEqual(types.filter(type => type.startsWith('dsc')), []);
    });

    it('reports problems in a configuration document', async () => {
        const document = uri('problems.dsc.yaml');
        client.open(document, 'yaml', DOCUMENT);
        const diagnostics = await client.waitForDiagnostics(document, params => params.diagnostics.length > 0);
        const codes = diagnostics.map(diagnostic => diagnostic.code);
        assert.ok(codes.includes('unknownFunction'), `expected unknownFunction in ${JSON.stringify(codes)}`);
        assert.ok(diagnostics.every(diagnostic => diagnostic.source === 'dsc'));

        const unknown = diagnostics.find(diagnostic => diagnostic.code === 'unknownFunction')!;
        assert.strictEqual(unknown.range.start.line, 14);
        assert.strictEqual(DOCUMENT.split('\n')[14].slice(unknown.range.start.character, unknown.range.end.character), 'notAFunction');
    });

    it('offers the quick fix that travelled with a problem', async () => {
        const document = uri('problems.dsc.yaml');
        const diagnostics = await client.waitForDiagnostics(document, params => params.diagnostics.length > 0);
        const unused = diagnostics.find(diagnostic => markdownOf(diagnostic.message).includes('unused'));
        assert.ok(unused, `expected a problem about the unused variable in ${JSON.stringify(diagnostics.map(d => markdownOf(d.message)))}`);

        const actions = await client.request<CodeAction[]>('textDocument/codeAction', {
            textDocument: { uri: document },
            range: unused.range,
            context: { diagnostics: [unused] },
        });
        assert.ok(actions.length > 0, 'expected a quick fix');
        const edits = actions[0].edit?.changes?.[document];
        assert.ok(edits && edits.length > 0, 'expected the quick fix to edit the document');
        assert.strictEqual(actions[0].kind, 'quickfix');

        // A client that doesn't send `data` back still gets the fix.
        const bare = { ...unused, data: undefined };
        const again = await client.request<CodeAction[]>('textDocument/codeAction', {
            textDocument: { uri: document },
            range: unused.range,
            context: { diagnostics: [bare] },
        });
        assert.deepStrictEqual(again[0].edit, actions[0].edit);
    });

    it('offers no quick fix while the document changed and was not checked again', async () => {
        const document = uri('stale.dsc.yaml');
        client.open(document, 'yaml', DOCUMENT);
        const before = await client.waitForDiagnostics(document, params => params.diagnostics.length > 0);
        const unused = before.find(diagnostic => markdownOf(diagnostic.message).includes('unused'))!;
        const ask = (diagnostic: Diagnostic): Promise<CodeAction[]> => client.request<CodeAction[]>('textDocument/codeAction', {
            textDocument: { uri: document },
            range: diagnostic.range,
            context: { diagnostics: [diagnostic] },
        });
        const original = (await ask(unused)).find(action => action.edit)?.edit?.changes?.[document];
        assert.ok(original && original.length > 0, 'expected a quick fix to begin with');

        // A line is added above the problem: the edits of the fix now point one line too high.
        client.replace(document, `# A comment\n${DOCUMENT}`);
        assert.deepStrictEqual((await ask(unused)).filter(action => action.edit), []);
        assert.deepStrictEqual((await ask({ ...unused, data: undefined })).filter(action => action.edit), []);

        const after = await client.waitForDiagnostics(document, params => params.version === 2);
        const moved = after.find(diagnostic => markdownOf(diagnostic.message).includes('unused'))!;
        assert.strictEqual(moved.range.start.line, unused.range.start.line + 1);
        const edits = (await ask(moved)).find(action => action.edit)?.edit?.changes?.[document];
        assert.ok(edits && edits.length > 0, 'expected the quick fix to be back');
        // The same fix, one line further down.
        assert.deepStrictEqual(
            edits.map(edit => [edit.range.start.line, edit.range.end.line, edit.newText]),
            original.map(edit => [edit.range.start.line + 1, edit.range.end.line + 1, edit.newText]),
        );
        client.close(document);
    });

    it('checks a document again when it changes, and takes the problems away when it is closed', async () => {
        const document = uri('changing.dsc.yaml');
        client.open(document, 'yaml', DOCUMENT);
        await client.waitForDiagnostics(document, params => params.diagnostics.some(d => d.code === 'unknownFunction'));

        client.replace(document, DOCUMENT.replace('notAFunction', 'concat').replace("('x')", "('x', 'y')"));
        const fixed = await client.waitForDiagnostics(document, params => params.version === 2);
        assert.ok(!fixed.some(diagnostic => diagnostic.code === 'unknownFunction'));

        client.close(document);
        const cleared = await client.waitForDiagnostics(document, params => params.diagnostics.length === 0);
        assert.deepStrictEqual(cleared, []);
    });

    it('suggests the sections of a document', async () => {
        const document = uri('completion.dsc.yaml');
        const text = '$schema: https://aka.ms/dsc/schemas/v3/bundled/config/document.json\n';
        client.open(document, 'yaml', text);
        const items = await client.request<CompletionItem[] | null>('textDocument/completion', {
            textDocument: { uri: document },
            position: { line: 1, character: 0 },
            context: { triggerKind: 1 },
        });
        assert.ok(items && items.length > 0, 'expected suggestions');
        const labels = items.map(item => item.label);
        assert.ok(labels.includes('resources'), `expected resources in ${JSON.stringify(labels)}`);
        const resources = items.find(item => item.label === 'resources')!;
        assert.ok(resources.textEdit && 'range' in resources.textEdit, 'expected a text edit with a range');
        // No client command was announced, so nothing asks the editor to open the list again.
        assert.ok(items.every(item => item.command === undefined));
        // This client didn't say it can insert snippets, so it gets none: no tab stops, no placeholders.
        const snippetLike = items.filter(item => item.insertTextFormat === 2 || /\$\d|\$\{\d/.test(item.textEdit?.newText ?? ''));
        assert.deepStrictEqual(snippetLike.map(item => item.label), []);
        // Nor did it say it shows Markdown, so what explains a suggestion is plain text.
        const documented = items.filter(item => item.documentation !== undefined);
        assert.ok(documented.length > 0, 'expected suggestions with an explanation');
        for (const item of documented) {
            const documentation = item.documentation as MarkupContent;
            assert.strictEqual(documentation.kind, 'plaintext', item.label);
            assert.ok(!/\*\*|`/.test(documentation.value), `${item.label}: ${documentation.value}`);
        }
    });

    it('indents the lines of a suggestion for a client that puts the text in as it is', async () => {
        const document = uri('indentation.dsc.yaml');
        const text = [
            '$schema: https://aka.ms/dsc/schemas/v3/bundled/config/document.json',
            'resources:',
            '  - name: Greeting',
            '    type: Microsoft.DSC.Debug/Echo',
            '    ',
        ].join('\n');
        client.open(document, 'yaml', text);
        const items = await client.request<CompletionItem[] | null>('textDocument/completion', {
            textDocument: { uri: document },
            position: { line: 4, character: 4 },
            context: { triggerKind: 1 },
        });
        const dependsOn = items?.find(item => item.label === 'dependsOn');
        assert.ok(dependsOn, `expected dependsOn in ${JSON.stringify(items?.map(item => item.label))}`);
        // The entry belongs to the instance; two columns less and it would be a new instance.
        assert.deepStrictEqual(acceptLiterally(text, dependsOn).split('\n').slice(4), ['    dependsOn:', '      - ']);
        assert.strictEqual(dependsOn.insertTextMode, undefined);
        client.close(document);
    });

    it('suggests functions inside an expression', async () => {
        const document = uri('functions.dsc.yaml');
        const text = [
            '$schema: https://aka.ms/dsc/schemas/v3/bundled/config/document.json',
            'resources:',
            '  - name: Greeting',
            '    type: Microsoft.DSC.Debug/Echo',
            '    properties:',
            '      output: "[con"',
            '',
        ].join('\n');
        client.open(document, 'yaml', text);
        const items = await client.request<CompletionItem[] | null>('textDocument/completion', {
            textDocument: { uri: document },
            position: positionAfter(text, '"[con'),
            context: { triggerKind: 1 },
        });
        assert.ok(items?.some(item => item.label === 'concat'), `expected concat in ${JSON.stringify(items?.map(item => item.label))}`);
    });

    it('explains a function on hover', async () => {
        const document = uri('problems.dsc.yaml');
        const position = positionAfter(DOCUMENT, '"[con');
        const hover = await client.request<Hover | null>('textDocument/hover', { textDocument: { uri: document }, position });
        assert.ok(hover, 'expected a hover');
        assert.ok(markdownOf(hover.contents).toLowerCase().includes('concat'));
        assert.strictEqual(hover.range?.start.line, position.line);
        // As plain text, for a client that didn't say it shows Markdown.
        assert.strictEqual((hover.contents as MarkupContent).kind, 'plaintext');
        assert.ok(!/\*\*|`/.test(markdownOf(hover.contents)), markdownOf(hover.contents));
    });

    it('shows the signature of the function being called', async () => {
        const document = uri('problems.dsc.yaml');
        const help = await client.request<SignatureHelp | null>('textDocument/signatureHelp', {
            textDocument: { uri: document },
            position: positionAfter(DOCUMENT, "concat('web-', "),
        });
        assert.ok(help && help.signatures.length === 1, 'expected one signature');
        assert.ok(help.signatures[0].label.startsWith('concat'));
        assert.strictEqual(help.activeParameter, 1);
        // This client didn't say it can take a parameter as a place in the label, so it gets the text.
        const labels = help.signatures[0].parameters?.map(parameter => parameter.label) ?? [];
        assert.ok(labels.length > 0 && labels.every(label => typeof label === 'string' && label.length > 0), JSON.stringify(labels));
        assert.ok(labels.every(label => help.signatures[0].label.includes(label as string)));
    });

    it('highlights the parts of an expression', async () => {
        const document = uri('problems.dsc.yaml');
        const tokens = await client.request<SemanticTokens>('textDocument/semanticTokens/full', { textDocument: { uri: document } });
        assert.ok(tokens.data.length > 0, 'expected tokens');
        assert.strictEqual(tokens.data.length % 5, 0);
        const legend = client.initializeResult.capabilities.semanticTokensProvider!.legend;
        const used = new Set<string>();
        for (let index = 3; index < tokens.data.length; index += 5) {
            used.add(legend.tokenTypes[tokens.data[index]]);
        }
        assert.ok(used.has('function'), `expected a function token in ${JSON.stringify([...used])}`);
    });

    it('links to an included file that exists', async () => {
        fs.writeFileSync(path.join(home, 'included.dsc.yaml'), 'resources: []\n');
        const document = uri('include.dsc.yaml');
        const text = [
            '$schema: https://aka.ms/dsc/schemas/v3/bundled/config/document.json',
            'resources:',
            '  - name: Shared',
            '    type: Microsoft.DSC/Include',
            '    properties:',
            '      configurationFile: included.dsc.yaml',
            '  - name: Missing',
            '    type: Microsoft.DSC/Include',
            '    properties:',
            '      configurationFile: missing.dsc.yaml',
            '',
        ].join('\n');
        client.open(document, 'yaml', text);
        const links = await client.request<DocumentLink[]>('textDocument/documentLink', { textDocument: { uri: document } });
        assert.strictEqual(links.length, 1);
        assert.strictEqual(links[0].range.start.line, 5);
        assert.strictEqual(URI.parse(links[0].target!).fsPath.toLowerCase(), path.join(home, 'included.dsc.yaml').toLowerCase());
    });

    it('notices that an included file appeared or disappeared, without help from the client', async () => {
        // This client watches no files, and the document is in no workspace.
        const document = uri('include.dsc.yaml');
        const missing = (diagnostics: Diagnostic[]): string[] => diagnostics
            .filter(diagnostic => diagnostic.code === 'missingIncludeFile')
            .map(diagnostic => markdownOf(diagnostic.message));
        const first = await client.waitForDiagnostics(document, params => missing(params.diagnostics).length > 0);
        assert.strictEqual(missing(first).length, 1);
        assert.ok(missing(first)[0].includes('missing.dsc.yaml'));

        fs.writeFileSync(path.join(home, 'missing.dsc.yaml'), 'resources: []\n');
        await client.waitForDiagnostics(document, params => missing(params.diagnostics).length === 0);

        fs.rmSync(path.join(home, 'included.dsc.yaml'));
        const last = await client.waitForDiagnostics(document, params => missing(params.diagnostics).length > 0);
        assert.ok(missing(last)[0].includes('included.dsc.yaml'));
    });

    it('takes a file for a configuration document by its $schema, for as long as it has it', async () => {
        // Nothing in the name says what it is.
        const document = uri('machine.yaml');
        client.open(document, 'yaml', DOCUMENT);
        const diagnostics = await client.waitForDiagnostics(document, params => params.diagnostics.length > 0);
        assert.ok(diagnostics.some(diagnostic => diagnostic.code === 'unknownFunction'));
        const hover = await client.request<Hover | null>('textDocument/hover', { textDocument: { uri: document }, position: positionAfter(DOCUMENT, '"[con') });
        assert.ok(hover, 'expected a hover');

        // With another schema it is somebody else's file: the problems go and nothing is said about it.
        client.replace(document, OTHER_DOCUMENT);
        assert.deepStrictEqual(await client.waitForDiagnostics(document, params => params.diagnostics.length === 0), []);
        assert.strictEqual(await client.request('textDocument/hover', { textDocument: { uri: document }, position: positionAfter(OTHER_DOCUMENT, '"[con') }), null);

        client.replace(document, DOCUMENT);
        await client.waitForDiagnostics(document, params => params.diagnostics.length > 0);
        client.close(document);
    });

    it('goes by the file name when the client names the language its own way', async () => {
        const document = uri('editor.dsc.yaml');
        client.open(document, 'some-editor-yaml', DOCUMENT);
        const diagnostics = await client.waitForDiagnostics(document, params => params.diagnostics.length > 0);
        assert.ok(diagnostics.some(diagnostic => diagnostic.code === 'unknownFunction'));
        client.close(document);
    });

    it('counts positions the way the protocol does when a line has characters outside the basic range', async () => {
        // Each of these takes two units in UTF-16 (the second one four); a count of characters or bytes would be off.
        const text = [
            '$schema: https://aka.ms/dsc/schemas/v3/bundled/config/document.json',
            'resources:',
            '  - name: Emoji',
            '    type: Microsoft.DSC.Debug/Echo',
            '    properties:',
            "      \"\u{1F600}\u{1F44D}\u{1F3FD}\": \"[notAFunction('x')]\"",
            '',
        ].join('\n');
        const line = text.split('\n')[5];
        const start = line.indexOf('notAFunction');
        assert.ok(start > [...line].indexOf('n', [...line].indexOf('[')), 'expected the line to be longer in UTF-16 units than in characters');

        const document = uri('emoji.dsc.yaml');
        client.open(document, 'yaml', text);
        const diagnostics = await client.waitForDiagnostics(document, params => params.diagnostics.some(d => d.code === 'unknownFunction'));
        const unknown = diagnostics.find(diagnostic => diagnostic.code === 'unknownFunction')!;
        assert.deepStrictEqual(unknown.range, { start: { line: 5, character: start }, end: { line: 5, character: start + 'notAFunction'.length } });

        // The same place in the highlighting, which counts from the token before.
        const tokens = await client.request<SemanticTokens>('textDocument/semanticTokens/full', { textDocument: { uri: document } });
        const starts: number[] = [];
        let tokenLine = 0;
        let character = 0;
        for (let index = 0; index < tokens.data.length; index += 5) {
            character = tokens.data[index] === 0 ? character + tokens.data[index + 1] : tokens.data[index + 1];
            tokenLine += tokens.data[index];
            if (tokenLine === 5 && tokens.data[index + 2] === 'notAFunction'.length) {
                starts.push(character);
            }
        }
        assert.deepStrictEqual(starts, [start]);

        const items = await client.request<CompletionItem[] | null>('textDocument/completion', {
            textDocument: { uri: document },
            position: { line: 5, character: start + 1 },
            context: { triggerKind: 1 },
        });
        // A suggestion replaces the name that is being typed, from where it starts.
        const edit = items?.find(item => item.label === 'not')?.textEdit as { range: { start: { line: number; character: number } } } | undefined;
        assert.deepStrictEqual(edit?.range.start, { line: 5, character: start });
        client.close(document);
    });

    it('stays silent in a file that is not a configuration document', async () => {
        const document = uri('plain.yaml');
        client.open(document, 'yaml', OTHER_DOCUMENT);
        const position = positionAfter(OTHER_DOCUMENT, '"[con');
        assert.strictEqual(await client.request('textDocument/completion', { textDocument: { uri: document }, position }), null);
        assert.strictEqual(await client.request('textDocument/hover', { textDocument: { uri: document }, position }), null);
        const tokens = await client.request<SemanticTokens>('textDocument/semanticTokens/full', { textDocument: { uri: document } });
        assert.deepStrictEqual(tokens.data, []);
        // Longer than the wait before a document is checked.
        await new Promise(resolve => setTimeout(resolve, 800));
        assert.strictEqual(client.reportedDiagnostics(document), undefined);
    });

    it('reports that dsc was not found, and still answers what a run needs', async () => {
        const status = await client.waitForStatus(candidate => candidate.state === 'notFound');
        assert.strictEqual(status.dscPath, undefined);
        const context = await client.request<RunContextResult>(RUN_CONTEXT_REQUEST, { types: ['Microsoft.DSC.Debug/Echo', 'string'] });
        assert.strictEqual(context.status.state, 'notFound');
        assert.deepStrictEqual(context.resources, []);
    });

    it('writes nothing but the protocol to standard output', () => {
        assert.deepStrictEqual(client.protocolErrors, []);
    });
});

describe('Language server for a client that can do more', function () {
    this.timeout(60000);

    let home: string;
    let client: TestClient;
    let document: string;

    before(async () => {
        home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsc-server-test-'));
        client = new TestClient(home);
        await client.initialize({ expressionTokenTypes: true }, {
            textDocument: {
                ...MINIMAL.textDocument,
                completion: { completionItem: { snippetSupport: true, documentationFormat: ['markdown', 'plaintext'] } },
                hover: { contentFormat: ['markdown', 'plaintext'] },
                signatureHelp: {
                    signatureInformation: { documentationFormat: ['markdown', 'plaintext'], parameterInformation: { labelOffsetSupport: true } },
                },
            },
            workspace: { workspaceEdit: { documentChanges: true } },
        });
        document = URI.file(path.join(home, 'capable.dsc.yaml')).toString();
        client.open(document, 'yaml', DOCUMENT);
    });

    after(async () => {
        await client.stop();
        fs.rmSync(home, { recursive: true, force: true });
    });

    it('suggests snippets', async () => {
        const sections = URI.file(path.join(home, 'sections.dsc.yaml')).toString();
        client.open(sections, 'yaml', '$schema: https://aka.ms/dsc/schemas/v3/bundled/config/document.json\n');
        const items = await client.request<CompletionItem[] | null>('textDocument/completion', {
            textDocument: { uri: sections },
            position: { line: 1, character: 0 },
            context: { triggerKind: 1 },
        });
        const snippets = (items ?? []).filter(item => item.insertTextFormat === 2);
        assert.ok(snippets.length > 0, 'expected snippets');
        assert.ok(snippets.some(item => /\$\d|\$\{\d/.test(item.textEdit?.newText ?? '')), 'expected a tab stop or a placeholder');
        const documented = (items ?? []).filter(item => item.documentation !== undefined);
        assert.ok(documented.length > 0 && documented.every(item => (item.documentation as MarkupContent).kind === 'markdown'));
    });

    it('explains in Markdown', async () => {
        const hover = await client.request<Hover | null>('textDocument/hover', {
            textDocument: { uri: document },
            position: positionAfter(DOCUMENT, '"[con'),
        });
        assert.ok(hover, 'expected a hover');
        assert.strictEqual((hover.contents as MarkupContent).kind, 'markdown');
        assert.ok(/\*\*|`/.test(markdownOf(hover.contents)), markdownOf(hover.contents));
    });

    it('uses its own names for the parts of an expression when the client asked for them', () => {
        const types = client.initializeResult.capabilities.semanticTokensProvider!.legend.tokenTypes;
        for (const type of ['dscExpressionBracket', 'dscExpressionPunctuation', 'dscExpressionNamespace', 'dscExpressionFunction', 'dscExpressionProperty']) {
            assert.ok(types.includes(type), `expected ${type} in ${JSON.stringify(types)}`);
        }
    });

    it('points a parameter out by its place in the signature', async () => {
        const help = await client.request<SignatureHelp | null>('textDocument/signatureHelp', {
            textDocument: { uri: document },
            position: positionAfter(DOCUMENT, "concat('web-', "),
        });
        assert.ok(help && help.signatures.length === 1, 'expected one signature');
        const signature = help.signatures[0];
        assert.ok(signature.parameters && signature.parameters.length > 0);
        for (const parameter of signature.parameters) {
            assert.ok(Array.isArray(parameter.label), JSON.stringify(parameter.label));
            const [start, end] = parameter.label as [number, number];
            assert.ok(start < end && end <= signature.label.length);
        }
    });

    it('ties a quick fix to the version of the document it was worked out for', async () => {
        const diagnostics = await client.waitForDiagnostics(document, params => params.diagnostics.length > 0);
        const unused = diagnostics.find(diagnostic => markdownOf(diagnostic.message).includes('unused'))!;
        const actions = await client.request<CodeAction[]>('textDocument/codeAction', {
            textDocument: { uri: document },
            range: unused.range,
            context: { diagnostics: [unused] },
        });
        const edit = actions.find(action => action.edit)?.edit;
        assert.ok(edit?.documentChanges && edit.documentChanges.length === 1, 'expected a versioned edit');
        assert.strictEqual(edit.changes, undefined);
        const change = edit.documentChanges[0] as TextDocumentEdit;
        assert.deepStrictEqual(change.textDocument, { uri: document, version: 1 });
        assert.ok(change.edits.length > 0);
    });
});

describe('Language server for a client that says nothing about itself', function () {
    this.timeout(60000);

    let home: string;
    let client: TestClient;
    let document: string;

    before(async () => {
        home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsc-server-test-'));
        client = new TestClient(home);
        // All it does is pass settings when it starts the server, the way a configuration file of an agent does.
        // They are under the name of their section, which is how a client writes them that sends the same
        // object again later as its settings.
        await client.initialize({ dsc: { validation: { enabled: false }, semanticHighlighting: { enabled: false } } }, {});
        document = URI.file(path.join(home, 'quiet.dsc.yaml')).toString();
        client.open(document, 'yaml', DOCUMENT);
    });

    after(async () => {
        await client.stop();
        fs.rmSync(home, { recursive: true, force: true });
    });

    it('works with the settings it was started with, and asks the client for none', async () => {
        const tokens = await client.request<SemanticTokens>('textDocument/semanticTokens/full', { textDocument: { uri: document } });
        assert.deepStrictEqual(tokens.data, []);
        // Longer than the wait before a document is checked.
        await new Promise(resolve => setTimeout(resolve, 800));
        assert.strictEqual(client.reportedDiagnostics(document), undefined);
        assert.strictEqual(client.configurationRequests, 0);
    });

    it('takes settings the client sends later, on top of the ones it started with', async () => {
        client.notify('workspace/didChangeConfiguration', { settings: { dsc: { validation: { enabled: true } } } });
        const diagnostics = await client.waitForDiagnostics(document, params => params.diagnostics.length > 0);
        assert.ok(diagnostics.some(diagnostic => diagnostic.code === 'unknownFunction'));
        // The highlighting was turned off at the start and wasn't mentioned since.
        const tokens = await client.request<SemanticTokens>('textDocument/semanticTokens/full', { textDocument: { uri: document } });
        assert.deepStrictEqual(tokens.data, []);
        assert.strictEqual(client.configurationRequests, 0);
    });

    it('leaves its settings alone when the client sends the ones of another server', async () => {
        // Without `dsc` in it, this is about somebody else.
        client.notify('workspace/didChangeConfiguration', { settings: { validation: { enabled: false }, yaml: { validate: true } } });
        client.replace(document, `${DOCUMENT}\n`);
        const diagnostics = await client.waitForDiagnostics(document, params => params.version === 2);
        assert.ok(diagnostics.some(diagnostic => diagnostic.code === 'unknownFunction'));
        client.replace(document, DOCUMENT);
        await client.waitForDiagnostics(document, params => params.version === 3);
    });

    it('answers in plain text and offers no quick fix it could not hand over', async () => {
        const hover = await client.request<Hover | null>('textDocument/hover', {
            textDocument: { uri: document },
            position: positionAfter(DOCUMENT, '"[con'),
        });
        assert.strictEqual((hover?.contents as MarkupContent | undefined)?.kind, 'plaintext');

        const diagnostics = await client.waitForDiagnostics(document, params => params.diagnostics.length > 0);
        const unused = diagnostics.find(diagnostic => markdownOf(diagnostic.message).includes('unused'))!;
        // A client that didn't say it takes a quick fix with its edit only takes commands.
        const actions = await client.request<unknown[]>('textDocument/codeAction', {
            textDocument: { uri: document },
            range: unused.range,
            context: { diagnostics: [unused] },
        });
        assert.deepStrictEqual(actions, []);
    });

    it('writes nothing but the protocol to standard output', () => {
        assert.deepStrictEqual(client.protocolErrors, []);
    });
});

describe('Language server for a client that can be asked for its settings', function () {
    this.timeout(60000);

    let home: string;
    let client: TestClient;
    let document: string;

    before(async () => {
        home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsc-server-test-'));
        client = new TestClient(home);
        // It has part of the settings itself; the rest stays as it was at the start.
        client.configuration = { validation: { enabled: false } };
        await client.initialize(
            { settings: { validation: { enabled: true }, semanticHighlighting: { enabled: false } } },
            { ...MINIMAL, workspace: { configuration: true } },
        );
        document = URI.file(path.join(home, 'asked.dsc.yaml')).toString();
        client.open(document, 'yaml', DOCUMENT);
    });

    after(async () => {
        await client.stop();
        fs.rmSync(home, { recursive: true, force: true });
    });

    it('lets what the client answers win over what it passed at the start', async () => {
        await new Promise(resolve => setTimeout(resolve, 800));
        assert.strictEqual(client.reportedDiagnostics(document), undefined);
        assert.ok(client.configurationRequests > 0, 'expected the server to ask for the settings');
    });

    it('asks again when the client says its settings changed', async () => {
        const asked = client.configurationRequests;
        client.configuration = { validation: { enabled: true } };
        client.notify('workspace/didChangeConfiguration', { settings: null });
        const diagnostics = await client.waitForDiagnostics(document, params => params.diagnostics.length > 0);
        assert.ok(diagnostics.some(diagnostic => diagnostic.code === 'unknownFunction'));
        assert.ok(client.configurationRequests > asked);
        // Still off: the client never answered anything about it.
        const tokens = await client.request<SemanticTokens>('textDocument/semanticTokens/full', { textDocument: { uri: document } });
        assert.deepStrictEqual(tokens.data, []);
    });
});

describe('Language server while its first check waits', function () {
    this.timeout(60000);

    let home: string;
    let client: TestClient;

    before(async () => {
        home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsc-server-test-'));
        client = new TestClient(home);
        // Nothing is checked before the settings are in, and this client takes its time.
        client.configurationDelay = 1500;
        await client.initialize({}, { ...MINIMAL, workspace: { configuration: true } });
    });

    after(async () => {
        await client.stop();
        fs.rmSync(home, { recursive: true, force: true });
    });

    it('reports nothing about a file that stopped being a configuration document', async () => {
        const changed = URI.file(path.join(home, 'changed.yaml')).toString();
        const kept = URI.file(path.join(home, 'kept.yaml')).toString();
        client.open(changed, 'yaml', DOCUMENT);
        client.open(kept, 'yaml', DOCUMENT);
        // The wait before a check is over by now, and the check itself waits for the settings.
        await new Promise(resolve => setTimeout(resolve, 700));
        client.replace(changed, OTHER_DOCUMENT);

        const diagnostics = await client.waitForDiagnostics(kept, params => params.diagnostics.length > 0);
        assert.ok(diagnostics.some(diagnostic => diagnostic.code === 'unknownFunction'));
        await new Promise(resolve => setTimeout(resolve, 800));
        assert.deepStrictEqual(client.reportedDiagnostics(changed) ?? [], []);
    });
});

describe('Language server on the command line', function () {
    this.timeout(60000);

    function run(args: string[]): Promise<{ code: number | null; stdout: string; stderr: string }> {
        return new Promise(resolve => {
            const child = spawn(process.execPath, ['--require', 'ts-node/register', SERVER_ENTRY, ...args], {
                cwd: path.join(__dirname, '..'),
                env: { ...process.env, TS_NODE_TRANSPILE_ONLY: '1' },
                stdio: ['ignore', 'pipe', 'pipe'],
            });
            let stdout = '';
            let stderr = '';
            child.stdout.on('data', (chunk: Buffer) => stdout += chunk.toString('utf-8'));
            child.stderr.on('data', (chunk: Buffer) => stderr += chunk.toString('utf-8'));
            child.on('close', code => resolve({ code, stdout, stderr }));
        });
    }

    it('says how to start it when no transport is given, and not on standard output', async () => {
        const result = await run([]);
        assert.strictEqual(result.code, 1);
        assert.strictEqual(result.stdout, '');
        assert.ok(result.stderr.includes('--stdio'), result.stderr);
    });

    it('explains itself when asked', async () => {
        const result = await run(['--help']);
        assert.strictEqual(result.code, 0);
        assert.ok(result.stdout.includes('--stdio'), result.stdout);
    });
});

// Node can't start a script as an executable on Windows without a shell, so the tests that need a
// dsc are skipped there (CI runs on Linux).
const runnable = process.platform !== 'win32';

(runnable ? describe : describe.skip)('Language server with a fake dsc', function () {
    this.timeout(60000);

    let home: string;
    let client: TestClient;
    let document: string;

    before(async () => {
        home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsc-server-test-'));
        const fakeDsc = path.join(home, 'dsc');
        const fixture = path.join(__dirname, 'fixtures', 'fake-dsc.js');
        fs.writeFileSync(fakeDsc, `#!/bin/sh\nexec "${process.execPath}" "${fixture}" "$@"\n`, { mode: 0o755 });

        client = new TestClient(home);
        await client.initialize({
            // The settings arrive at start-up; this client can't be asked for them.
            settings: { path: fakeDsc, discovery: { useMcp: false }, server: { parseExpressions: false }, hover: { showValues: false } },
            runCommands: true,
            refreshCommand: 'example.refresh',
            retriggerCommand: 'example.suggest',
        });
        document = URI.file(path.join(home, 'machine.dsc.yaml')).toString();
        client.open(document, 'yaml', [
            '$schema: https://aka.ms/dsc/schemas/v3/bundled/config/document.json',
            'resources:',
            '  - name: OS',
            '    type: Microsoft/OSInfo',
            '    properties:',
            '      family: Windows',
            '  - name: Nothing',
            '    type: Not/Installed',
            '    properties: {}',
            '',
        ].join('\n'));
    });

    after(async () => {
        await client.stop();
        fs.rmSync(home, { recursive: true, force: true });
    });

    it('starts discovery when a document is opened and reports what it found', async () => {
        const status = await client.waitForStatus(candidate => candidate.state === 'ready');
        assert.strictEqual(status.dscVersion, '3.9.0-test');
        assert.strictEqual(status.canResolve, true);
        assert.ok(status.resourceCount >= 5, `expected the listed resources, got ${status.resourceCount}`);
        assert.ok(status.lastRefresh && !Number.isNaN(Date.parse(status.lastRefresh)));
    });

    it('reports a resource type that dsc does not have, with a way to refresh', async () => {
        await client.waitForStatus(candidate => candidate.state === 'ready');
        const diagnostics = await client.waitForDiagnostics(document, params => params.diagnostics.some(d => d.code === 'unknownResource'));
        const unknown = diagnostics.find(diagnostic => diagnostic.code === 'unknownResource')!;
        assert.strictEqual(unknown.range.start.line, 7);

        const actions = await client.request<CodeAction[]>('textDocument/codeAction', {
            textDocument: { uri: document },
            range: unknown.range,
            context: { diagnostics: [unknown] },
        });
        const refresh = actions.find(action => action.title === 'Refresh DSC resources');
        assert.strictEqual(refresh?.command?.command, 'example.refresh');
    });

    it('sends code lenses to a client that has the run commands', async () => {
        await client.waitForStatus(candidate => candidate.state === 'ready');
        assert.ok(client.initializeResult.capabilities.codeLensProvider);
        const lenses = await client.request<CodeLens[]>('textDocument/codeLens', { textDocument: { uri: document } });
        const commands = lenses.map(lens => lens.command?.command);
        assert.ok(commands.includes('dsc.config.resolve'));
        assert.ok(commands.includes('dsc.config.get'));
        const state = lenses.find(lens => lens.command?.command === 'dsc.instance.showState')!;
        assert.strictEqual(state.range.start.line, 2);
        assert.deepStrictEqual(state.command?.arguments, [document, ['resources', 0]]);
    });

    it('suggests the values a resource allows', async () => {
        await client.waitForStatus(candidate => candidate.state === 'ready');
        const items = await client.request<CompletionItem[] | null>('textDocument/completion', {
            textDocument: { uri: document },
            position: { line: 5, character: '      family: '.length },
            context: { triggerKind: 1 },
        });
        const labels = (items ?? []).map(item => item.label);
        assert.ok(labels.includes('Linux') && labels.includes('macOS'), `expected the allowed values in ${JSON.stringify(labels)}`);
    });

    it('tells a client what it needs to run a document', async () => {
        await client.waitForStatus(candidate => candidate.state === 'ready');
        const context = await client.request<RunContextResult>(RUN_CONTEXT_REQUEST, { types: ['microsoft/osinfo', 'Not/Installed', 'Microsoft/OSInfo'] });
        assert.strictEqual(context.status.dscPath, path.join(home, 'dsc'));
        assert.deepStrictEqual(context.resources.map(resource => resource.type), ['Microsoft/OSInfo']);
        assert.ok(context.resources[0].schema?.properties?.family);
        assert.ok(context.securityHost === undefined || typeof context.securityHost.elevated === 'boolean');
    });

    it('refreshes on command and answers with the new state', async () => {
        const status = await client.request<ServerStatus>('workspace/executeCommand', { command: SERVER_COMMANDS.refresh });
        assert.strictEqual(status.state, 'ready');
        assert.strictEqual(status.dscVersion, '3.9.0-test');
    });

    it('writes nothing but the protocol to standard output', () => {
        assert.deepStrictEqual(client.protocolErrors, []);
    });
});
