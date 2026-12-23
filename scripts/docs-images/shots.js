/*
 * Runs inside VS Code, started by scripts/capture-docs-images.js.
 *
 * Each shot brings the window into the state a page of the documentation
 * describes and saves a picture of it. The window is driven with the commands
 * of VS Code; the picture is taken over the DevTools protocol, which also lets
 * a shot wait until something is really on the screen.
 */
/* global WebSocket -- VS Code runs this, and its Node.js has one. */
const fs = require('fs');
const path = require('path');
const vscode = require('vscode');

const port = process.env.DSC_DOCS_CDP_PORT;
const outDir = process.env.DSC_DOCS_OUT;
const workspace = process.env.DSC_DOCS_WORKSPACE;
const only = (process.env.DSC_DOCS_ONLY || '').split(',').filter(Boolean);

const VIEWPORT = { width: 920, height: 560, deviceScaleFactor: 2 };
const SLOW = 240_000; // a run of dsc can take a while

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function waitFor(what, check, timeout = 30_000) {
    const end = Date.now() + timeout;
    for (;;) {
        const value = await check();
        if (value) {
            return value;
        }
        if (Date.now() > end) {
            throw new Error(`Timed out waiting for ${what}`);
        }
        await sleep(250);
    }
}

/** The window of VS Code, reached over the DevTools protocol. */
class Window {
    static async connect() {
        const targets = await waitFor('the DevTools port', async () => {
            try {
                const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
                return list.filter(target => target.type === 'page' && /workbench/.test(target.url));
            } catch {
                return undefined;
            }
        });
        const window = new Window();
        window.socket = new WebSocket(targets[0].webSocketDebuggerUrl);
        window.pending = new Map();
        window.nextId = 1;
        window.socket.addEventListener('message', event => {
            const message = JSON.parse(event.data);
            const waiting = window.pending.get(message.id);
            if (waiting) {
                window.pending.delete(message.id);
                if (message.error) {
                    waiting.reject(new Error(message.error.message));
                } else {
                    waiting.resolve(message.result);
                }
            }
        });
        await new Promise((resolve, reject) => {
            window.socket.addEventListener('open', resolve);
            window.socket.addEventListener('error', () => reject(new Error('Could not connect to the DevTools port')));
        });
        // The same size on every computer, and a window that behaves as if it
        // has the focus even when it is behind other windows.
        await window.resize();
        await window.send('Emulation.setFocusEmulationEnabled', { enabled: true });
        return window;
    }

    /** Sets the size of the window: wide for two documents next to each other. */
    resize(width = VIEWPORT.width, height = VIEWPORT.height) {
        return this.send('Emulation.setDeviceMetricsOverride', { ...VIEWPORT, width, height, mobile: false });
    }

    send(method, params = {}) {
        const id = this.nextId++;
        return new Promise((resolve, reject) => {
            this.pending.set(id, { resolve, reject });
            this.socket.send(JSON.stringify({ id, method, params }));
        });
    }

    /** Runs an expression in the window and returns its value. */
    async evaluate(expression) {
        const result = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
        if (result.exceptionDetails) {
            throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
        }
        return result.result.value;
    }

    /** The text of the first visible element that matches the selector, or undefined. */
    text(selector) {
        return this.evaluate(`(() => {
            for (const element of document.querySelectorAll(${JSON.stringify(selector)})) {
                const box = element.getBoundingClientRect();
                if (box.width > 0 && box.height > 0 && getComputedStyle(element).visibility !== 'hidden') {
                    return element.innerText || ' ';
                }
            }
        })()`);
    }

    /** Waits until a visible element that matches the selector contains the text. */
    see(selector, text, timeout) {
        return waitFor(`"${text || selector}" on the screen`, async () => {
            const found = await this.text(selector);
            return found !== undefined && (!text || found.includes(text));
        }, timeout);
    }

    async save(name, directory = outDir) {
        await sleep(600); // let animations and colors settle
        // The window is that of an extension under development, and its title says so.
        // A reader has the extension installed, so the picture shows the title they see.
        await this.evaluate(`(() => {
            for (const title of document.querySelectorAll('.window-title')) {
                title.textContent = title.textContent.replace('[Extension Development Host] ', '');
            }
        })()`);
        const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
        const file = path.join(directory, `${name}.png`);
        fs.writeFileSync(file, Buffer.from(data, 'base64'));
        console.log(`saved ${name}.png`);
    }

    close() {
        this.socket.close();
    }
}

const run = (command, ...args) => vscode.commands.executeCommand(command, ...args);
const type = text => run('type', { text });
/** Starts a command without waiting for it: a run command returns only when its notification is closed. */
const start = command => void run(command).then(undefined, error => console.error(error));

async function open(name, content = '') {
    const file = path.join(workspace, name);
    await run('workbench.action.files.saveAll');
    await run('workbench.action.closeAllEditors');
    fs.writeFileSync(file, content);
    const document = await vscode.workspace.openTextDocument(file);
    const editor = await vscode.window.showTextDocument(document);
    if (document.getText() !== content) {
        // VS Code still had the text of an earlier shot: read the file again.
        await run('workbench.action.files.revert');
        await waitFor(`the new text of ${name}`, () => document.getText() === content);
    }
    await run('workbench.action.focusActiveEditorGroup');
    return editor;
}

/** Puts the cursor in front of the first occurrence of `text`, or `offset` characters into it. */
function cursorAt(editor, text, offset = 0) {
    const index = editor.document.getText().indexOf(text);
    if (index < 0) {
        throw new Error(`"${text}" is not in ${editor.document.fileName}`);
    }
    const position = editor.document.positionAt(index + offset);
    editor.selection = new vscode.Selection(position, position);
    editor.revealRange(new vscode.Range(position, position));
}

async function clean() {
    await run('notifications.clearAll');
    await run('workbench.action.closePanel');
    await run('workbench.action.closeSidebar');
    await run('workbench.action.closeAuxiliaryBar');
}

/**
 * Waits until the language server knows the resources of dsc and is done
 * discovering: the DSC item in the status bar no longer spins.
 */
async function resourcesKnown(window) {
    const file = path.join(workspace, 'probe.dsc.yaml');
    fs.writeFileSync(file, '$schema: https://aka.ms/dsc/schemas/v3/bundled/config/document.json\nresources:\n  - name: probe\n    type: \n');
    const probe = await vscode.workspace.openTextDocument(file);
    await vscode.window.showTextDocument(probe);
    let count = -1;
    await waitFor('the resources of dsc', async () => {
        const list = await run('vscode.executeCompletionItemProvider', probe.uri, new vscode.Position(3, 10));
        const labels = (list?.items ?? []).map(item => String(item.label.label ?? item.label));
        if (labels.length !== count) {
            count = labels.length;
            console.log(`  ${count} suggestions after "type:"`);
        }
        return labels.some(label => label.includes('Microsoft.DSC.Debug/Echo'));
    }, SLOW);
    await waitFor('the end of discovery', () => window.evaluate(`(() => {
        const items = [...document.querySelectorAll('.statusbar-item')].filter(item => /DSC/.test(item.innerText));
        return items.length > 0 && !items.some(item => item.querySelector('.codicon-modifier-spin'));
    })()`), SLOW);
    await run('workbench.action.closeAllEditors');
    fs.rmSync(file);
}

const HELLO = `$schema: https://aka.ms/dsc/schemas/v3/bundled/config/document.json
parameters:
  environment:
    type: string
    defaultValue: prod
variables:
  unused: 1
resources:
  - name: Greeting
    type: Microsoft.DSC.Debug/Echo
    properties:
      output: "[concat('web-', parameters('environment'))]"
`;

const HELLO_FIXED = HELLO.replace('variables:\n  unused: 1\n', '');

const WEB = `$schema: https://aka.ms/dsc/schemas/v3/bundled/config/document.json
resources:
  - name: Demo setting
    type: Microsoft.Windows/Registry
    properties:
      keyPath: HKCU\\Software\\LibreDsc\\Demo
      valueName: Theme
      valueData:
        String: night-console
`;

const shots = {
    // Tutorial, step 1: the empty document.
    async 'new-document'(window) {
        await open('hello.dsc.yaml');
        await clean();
        await run('editor.action.triggerSuggest');
        await window.see('.suggest-widget', 'DSC configuration document');
        await window.save('new-document');
    },

    // Tutorial, step 1: the resource types of this computer.
    async 'resource-types'(window) {
        const editor = await open('hello.dsc.yaml');
        await clean();
        await run('editor.action.triggerSuggest');
        await window.see('.suggest-widget', 'DSC configuration document');
        await run('acceptSelectedSuggestion');
        await sleep(500);
        await type('Greeting');
        await run('jumpToNextSnippetPlaceholder');
        await sleep(300);
        await run('editor.action.triggerSuggest');
        await window.see('.suggest-widget', '/');
        await type('echo');
        await window.see('.suggest-widget', 'Microsoft.DSC.Debug/Echo');
        void editor;
        await window.save('resource-types');
    },

    // Features: the properties of a resource.
    async 'properties'(window) {
        const editor = await open('web.dsc.yaml', WEB.split('      keyPath')[0] + '      ');
        await clean();
        const end = editor.document.positionAt(editor.document.getText().length);
        editor.selection = new vscode.Selection(end, end);
        await run('editor.action.triggerSuggest');
        await window.see('.suggest-widget', 'keyPath');
        await window.save('properties');
    },

    // Tutorial, step 2: an expression with its own colors.
    async 'expression'(window) {
        const editor = await open('hello.dsc.yaml', HELLO);
        await clean();
        const end = editor.document.positionAt(editor.document.getText().length);
        editor.selection = new vscode.Selection(end, end);
        await window.see('.monaco-editor .squiggly-unnecessary, .monaco-editor .squiggly-inline-unnecessary', '', SLOW);
        await sleep(1500); // the colors of the expression arrive after the text
        await window.save('expression');
    },

    // Tutorial, step 2: the hover of a function, with its value.
    async 'hover'(window) {
        const editor = await open('hello.dsc.yaml', HELLO);
        await clean();
        cursorAt(editor, 'concat', 2);
        await sleep(1500);
        await waitFor('the value in the hover', async () => {
            await run('editor.action.showHover');
            await sleep(1500);
            const text = await window.text('.monaco-hover');
            if (text?.includes('web-prod')) {
                return true;
            }
            await run('editor.action.hideHover').then(undefined, () => undefined);
            return false;
        }, SLOW);
        await window.save('hover');
        await run('workbench.action.focusActiveEditorGroup');
    },

    // Tutorial, step 3: a quick fix.
    async 'quick-fix'(window) {
        const editor = await open('hello.dsc.yaml', HELLO);
        await clean();
        cursorAt(editor, 'unused', 2);
        await window.see('.monaco-editor .squiggly-unnecessary, .monaco-editor .squiggly-inline-unnecessary', '', SLOW);
        await sleep(500);
        await run('editor.action.quickFix');
        await window.see('.action-widget', "Remove variable 'unused'");
        await window.save('quick-fix');
        await run('hideCodeActionWidget').then(undefined, () => undefined);
    },

    // Tutorial, step 4: what the document turns into.
    async 'resolved'(window) {
        await window.resize(1240, 560);
        const editor = await open('hello.dsc.yaml', HELLO_FIXED);
        await clean();
        cursorAt(editor, '$schema');
        start('dsc.config.resolve');
        await waitFor('the resolved document', () => vscode.window.visibleTextEditors.length > 1, SLOW);
        await sleep(1500);
        await run('notifications.clearAll');
        await window.save('resolved');
    },

    // Tutorial, step 5 and "Run a document": the current state.
    async 'get'(window) {
        await window.resize(1240, 560);
        const editor = await open('hello.dsc.yaml', HELLO_FIXED);
        await clean();
        cursorAt(editor, '$schema');
        start('dsc.config.get');
        await waitFor('the result of get', () => vscode.window.visibleTextEditors.length > 1, SLOW);
        await window.see('.notification-toast', '', 15_000).then(undefined, () => undefined);
        await window.save('get');
    },

    // "Run a document": what applying the document would change.
    async 'what-if'(window) {
        await window.resize(1240, 560);
        const editor = await open('web.dsc.yaml', WEB);
        await clean();
        cursorAt(editor, '$schema');
        start('dsc.config.whatIf');
        await waitFor('the preview of the changes', () => vscode.window.visibleTextEditors.length > 1, SLOW);
        await window.see('.notification-toast', '', 15_000).then(undefined, () => undefined);
        await window.save('what-if');
    },

    // The last one: its problem stays in the status bar after the document is closed.
    // Features: a problem, in the document and in the Problems panel.
    async 'problem'(window) {
        await open('web.dsc.yaml', WEB.split('      keyPath')[0] + '      valueName: Theme\n');
        await clean();
        await run('workbench.actions.view.problems');
        await window.see('.markers-panel', 'keyPath', SLOW);
        await run('workbench.action.focusActiveEditorGroup');
        await window.save('problem');
    },
};

exports.run = async function () {
    const window = await Window.connect();
    try {
        await sleep(2000);
        await resourcesKnown(window);
        for (const [name, shot] of Object.entries(shots)) {
            if (only.length && !only.includes(name)) {
                continue;
            }
            console.log(`shot ${name}`);
            try {
                await window.resize();
                await shot(window);
            } catch (error) {
                // What the window looked like when the shot gave up.
                await window.save(`failed-${name}`, require('os').tmpdir()).then(undefined, () => undefined);
                throw error;
            }
        }
    } finally {
        window.close();
        await run('workbench.action.closeAllEditors').then(undefined, () => undefined);
    }
};
