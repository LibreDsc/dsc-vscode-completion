// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import * as assert from 'assert';
import { ChildProcess, spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { after, before, describe, it } from 'mocha';
import {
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
        this.connection.onRequest('workspace/semanticTokens/refresh', () => null);
        this.connection.onRequest('workspace/codeLens/refresh', () => null);
        this.connection.listen();
    }

    async initialize(options: DscInitializationOptions = {}): Promise<InitializeResult> {
        this.initializeResult = await this.connection.sendRequest('initialize', {
            processId: process.pid,
            rootUri: null,
            capabilities: {
                textDocument: { publishDiagnostics: { dataSupport: true } },
            },
            initializationOptions: options,
        }) as InitializeResult;
        await this.connection.sendNotification('initialized', {});
        return this.initializeResult;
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
        assert.ok(used.has('dscExpressionFunction'), `expected a function token in ${JSON.stringify([...used])}`);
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

    it('stays silent in a file that is not a configuration document', async () => {
        const document = uri('plain.yaml');
        client.open(document, 'yaml', DOCUMENT);
        const position = positionAfter(DOCUMENT, '"[con');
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
