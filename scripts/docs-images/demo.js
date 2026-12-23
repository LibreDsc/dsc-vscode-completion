/*
 * Runs inside VS Code, started by scripts/capture-demo-gif.js.
 *
 * It plays the demo of the README in the window, with the commands of VS Code,
 * and saves a picture of the window about twelve times a second over the
 * DevTools protocol. Waiting for dsc is left out of the recording, so the demo
 * is as long on a slow computer as on a fast one.
 *
 * The pictures and frames.ffconcat, which says how long each one is shown, go
 * to the folder in DSC_DEMO_FRAMES.
 */
/* global WebSocket -- VS Code runs this, and its Node.js has one. */
const fs = require('fs');
const path = require('path');
const vscode = require('vscode');

const port = process.env.DSC_DEMO_CDP_PORT;
const framesDir = process.env.DSC_DEMO_FRAMES;
const workspace = process.env.DSC_DEMO_WORKSPACE;
const FPS = Number(process.env.DSC_DEMO_FPS) || 12;

// The README shows the demo at 750 by 500: the same shape, and room to stay sharp.
const VIEWPORT = { width: 1050, height: 700, deviceScaleFactor: 1 };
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
        await sleep(200);
    }
}

/** The window of VS Code, reached over the DevTools protocol. */
class Window {
    static async connect() {
        const targets = await waitFor('the DevTools port', async () => {
            try {
                const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
                const pages = list.filter(target => target.type === 'page' && /workbench/.test(target.url));
                return pages.length > 0 ? pages : undefined;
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
        await window.send('Emulation.setDeviceMetricsOverride', { ...VIEWPORT, mobile: false });
        await window.send('Emulation.setFocusEmulationEnabled', { enabled: true });
        // The window is that of an extension under development, and its title says so.
        // A reader has the extension installed, so the demo shows the title they see.
        await window.evaluate(`(() => {
            const fix = () => {
                for (const title of document.querySelectorAll('.window-title')) {
                    if (title.textContent.includes('[Extension Development Host] ')) {
                        title.textContent = title.textContent.replace('[Extension Development Host] ', '');
                    }
                }
            };
            new MutationObserver(fix).observe(document.body, { subtree: true, childList: true, characterData: true });
            fix();
        })()`);
        return window;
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

    close() {
        this.socket.close();
    }
}

/**
 * Saves pictures of the window while it runs. Every picture is kept with the
 * moment it was taken, counted in recorded time: what happens in `cut` takes no
 * time in the demo.
 */
class Recorder {
    constructor(window) {
        this.window = window;
        this.frames = [];  // { file, at }, with `at` in recorded milliseconds
        this.recorded = 0; // the recorded time before the stretch that is running
        this.running = false;
    }

    now() {
        return this.recorded + (this.running ? Date.now() - this.since : 0);
    }

    start() {
        this.running = true;
        this.since = Date.now();
        this.loop = this.run();
    }

    async run() {
        while (this.running) {
            const started = Date.now();
            const at = this.now();
            const { data } = await this.window.send('Page.captureScreenshot', { format: 'png', optimizeForSpeed: true });
            const file = `frame-${String(this.frames.length).padStart(5, '0')}.png`;
            fs.writeFileSync(path.join(framesDir, file), Buffer.from(data, 'base64'));
            this.frames.push({ file, at });
            const rest = 1000 / FPS - (Date.now() - started);
            if (rest > 0) {
                await sleep(rest);
            }
        }
    }

    async stop() {
        if (!this.running) {
            return;
        }
        this.recorded = this.now();
        this.running = false;
        await this.loop;
    }

    /** Runs `action` without recording it: for the waits nobody wants to watch. */
    async cut(action) {
        await this.stop();
        try {
            return await action();
        } finally {
            this.start();
        }
    }

    /** Stops, and writes down for ffmpeg how long every picture is shown. */
    async finish() {
        await this.stop();
        if (this.frames.length === 0) {
            return;
        }
        const lines = ['ffconcat version 1.0'];
        this.frames.forEach((frame, index) => {
            const next = index + 1 < this.frames.length ? this.frames[index + 1].at : this.recorded;
            lines.push(`file ${frame.file}`, `duration ${(Math.max(next - frame.at, 1) / 1000).toFixed(3)}`);
        });
        // The concat format of ffmpeg only honors the last duration when the file is named once more.
        lines.push(`file ${this.frames[this.frames.length - 1].file}`);
        fs.writeFileSync(path.join(framesDir, 'frames.ffconcat'), lines.join('\n') + '\n');
        console.log(`recorded ${this.frames.length} pictures, ${(this.recorded / 1000).toFixed(1)} s`);
    }
}

const run = (command, ...args) => vscode.commands.executeCommand(command, ...args);
/** Runs a command that may not be there, or has nothing to do. */
const attempt = command => run(command).then(undefined, () => undefined);
/** Starts a command without waiting for it: a run command returns only when its notification is closed. */
const start = command => void run(command).then(undefined, error => console.error(error));

/** Types like a person does: a character at a time. */
async function type(text, delay = 42) {
    for (const character of text) {
        await run('type', { text: character });
        await sleep(delay);
    }
}

async function enter() {
    await run('hideSuggestWidget');
    await run('type', { text: '\n' });
    await sleep(250);
}

async function open(name, content = '') {
    const file = path.join(workspace, name);
    fs.writeFileSync(file, content);
    const document = await vscode.workspace.openTextDocument(file);
    const editor = await vscode.window.showTextDocument(document);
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

function cursorAtEnd(editor) {
    const end = editor.document.positionAt(editor.document.getText().length);
    editor.selection = new vscode.Selection(end, end);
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
        return labels.some(label => label.includes('Microsoft.Windows/Registry')) && labels.some(label => label.includes('Microsoft.Windows/Service'));
    }, SLOW);
    await waitFor('the end of discovery', () => window.evaluate(`(() => {
        const items = [...document.querySelectorAll('.statusbar-item')].filter(item => /DSC/.test(item.innerText));
        return items.length > 0 && !items.some(item => item.querySelector('.codicon-modifier-spin'));
    })()`), SLOW);
    await run('workbench.action.closeAllEditors');
    fs.rmSync(file);
}

/** The first line of the suggestion that has the focus. */
async function focused(window) {
    const text = await window.evaluate("document.querySelector('.suggest-widget .monaco-list-row.focused')?.innerText");
    return (text || '').split('\n')[0].trim();
}

/** Opens the suggestions, narrows them by typing, and takes the one with exactly this label. */
async function pick(window, typed, label, hold = 600) {
    await run('editor.action.triggerSuggest');
    await window.see('.suggest-widget', '');
    await sleep(220);
    await type(typed, 75);
    await window.see('.suggest-widget', label.split(' [')[0]);
    await sleep(300);
    for (let step = 0; await focused(window) !== label; step++) {
        if (step === 30) {
            throw new Error(`"${label}" is not in the suggestions`);
        }
        await run('selectNextSuggestion');
        await sleep(260);
    }
    await sleep(hold);
    await run('acceptSelectedSuggestion');
    await sleep(350);
}

/** Waits, unrecorded, until a problem that mentions this text is reported for the document. */
function problem(recorder, editor, text) {
    return recorder.cut(async () => {
        await waitFor(`a problem about ${text}`, () => {
            const found = vscode.languages.getDiagnostics(editor.document.uri);
            return found.some(diagnostic => diagnostic.message.includes(text));
        }, SLOW);
        await sleep(600); // until it is drawn
    });
}

/** Opens the quick fixes at the cursor and takes the first one. */
async function quickFix(window, title) {
    await sleep(350);
    await run('editor.action.quickFix');
    await window.see('.action-widget', title);
    await sleep(1000);
    await run('acceptSelectedCodeAction');
    await sleep(650);
}

/** Shows the hover at the cursor once it has this text. The wait is not recorded. */
function hover(window, recorder, text) {
    return recorder.cut(() => waitFor(`"${text}" in the hover`, async () => {
        await run('editor.action.showHover');
        await sleep(1200);
        const shown = await window.text('.monaco-hover');
        if (shown?.includes(text)) {
            return true;
        }
        await attempt('editor.action.hideHover');
        return false;
    }, SLOW));
}

const PROBLEMS = `$schema: https://aka.ms/dsc/schemas/v3/bundled/config/document.json
variables:
  unused: 1
resources:
  - name: Print spooler
    type: Microsoft.Windows/Service
    properties:
      name: Spooler
      startTyp: Automatc
`;

// The last line is written in the demo.
const SITE = `$schema: https://aka.ms/dsc/schemas/v3/bundled/config/document.json
parameters:
  environment:
    type: string
    allowedValues: [dev, prod]
    defaultValue: prod
variables:
  demoKey: HKCU\\Software\\DscDemo
resources:
  - name: Site name
    type: Microsoft.Windows/Registry
    properties:
      keyPath: "[variables('demoKey')]"
      valueName: Site
      valueData:
        String: `;

/** From an empty file to a resource instance, with suggestions all the way. */
async function fromScratch(window, recorder) {
    await open('demo.dsc.yaml');
    await clean();
    recorder.start();
    await sleep(700);
    await run('editor.action.triggerSuggest');
    await window.see('.suggest-widget', 'DSC configuration document');
    await sleep(1000);
    await run('acceptSelectedSuggestion');
    await sleep(450);
    await type('Demo greeting');
    await sleep(200);
    await run('hideSuggestWidget');
    await run('jumpToNextSnippetPlaceholder');
    await sleep(200);
    await pick(window, 'reg', 'Microsoft.Windows/Registry [required only]', 700);
    await sleep(250);
    await type('HKCU\\Software\\DscDemo');
    await attempt('leaveSnippet');
    await enter();
    await pick(window, 'valueN', 'valueName', 350);
    await type('Greeting');
    await attempt('leaveSnippet');
    await enter();
    await pick(window, 'valueD', 'valueData', 350);
    await attempt('leaveSnippet');
    await enter();
    await type('  ', 30);
    await pick(window, 'Str', 'String', 500);
    await type('Hello from DSC');
    await run('hideSuggestWidget');
    await attempt('leaveSnippet');
    await sleep(1300);
}

/** Three problems, each solved with its quick fix. */
async function quickFixes(window, recorder) {
    const editor = await recorder.cut(async () => {
        const opened = await open('problems.dsc.yaml', PROBLEMS);
        cursorAt(opened, '$schema');
        return opened;
    });
    await problem(recorder, editor, 'startTyp');
    await sleep(1300);
    cursorAt(editor, 'startTyp', 3);
    await quickFix(window, "Change to 'startType'");
    // The value is only checked once its property is one the resource has.
    await problem(recorder, editor, 'Automatc');
    await sleep(300);
    cursorAt(editor, 'Automatc', 3);
    await quickFix(window, "Change to 'Automatic'");
    cursorAt(editor, 'unused', 3);
    await quickFix(window, 'Remove');
    await sleep(900);
}

/** An expression: suggestions while writing it, its colors, its value, and what the document turns into. */
async function expression(window, recorder) {
    const editor = await recorder.cut(async () => {
        const opened = await open('site.dsc.yaml', SITE);
        cursorAtEnd(opened);
        await sleep(2500);
        return opened;
    });
    await sleep(900);
    await type('"[', 110);
    await sleep(200);
    await pick(window, 'con', 'concat', 600);
    await sleep(500);
    await type("'web-', ");
    await pick(window, 'par', 'parameters', 450);
    await window.see('.suggest-widget', 'environment');
    await sleep(700);
    await run('acceptSelectedSuggestion');
    await sleep(300);
    await run('cursorLineEnd');
    await type(']"', 110);
    await run('hideSuggestWidget');
    await attempt('closeParameterHints');
    await attempt('leaveSnippet');
    const written = "String: \"[concat('web-', parameters('environment'))]\"";
    if (!editor.document.getText().endsWith(written)) {
        throw new Error(`The expression was not written as planned:\n${editor.document.getText()}`);
    }
    await recorder.cut(() => sleep(1500)); // the colors of the expression arrive after the text
    await sleep(900);

    cursorAt(editor, "concat('web-'", 2);
    await hover(window, recorder, 'web-prod');
    await sleep(2400);
    await attempt('editor.action.hideHover');
    await run('workbench.action.focusActiveEditorGroup');
    await sleep(400);

    start('dsc.config.resolve');
    await recorder.cut(async () => {
        await waitFor('the resolved document', () => vscode.window.visibleTextEditors.length > 1, SLOW);
        await sleep(1500);
    });
    await sleep(2700);

    await recorder.cut(async () => {
        await run('notifications.clearAll');
        await run('workbench.action.focusFirstEditorGroup');
        await run('workbench.action.closeEditorsInOtherGroups');
        await waitFor('the document on its own', () => vscode.window.visibleTextEditors.length === 1);
        await vscode.window.showTextDocument(editor.document);
        await sleep(500);
        start('dsc.config.whatIf');
        await waitFor('the preview of the changes', () => vscode.window.visibleTextEditors.length > 1, SLOW);
        await window.see('.notification-toast', '', 15_000).then(undefined, () => undefined);
        await sleep(1200);
    });
    await sleep(3600);
}

exports.run = async function () {
    const window = await Window.connect();
    const recorder = new Recorder(window);
    try {
        await sleep(2000);
        await resourcesKnown(window);
        for (const scene of [fromScratch, quickFixes, expression]) {
            console.log(`scene ${scene.name}`);
            await scene(window, recorder);
        }
        await recorder.finish();
    } catch (error) {
        // What the window looked like when the demo gave up.
        const { data } = await window.send('Page.captureScreenshot', { format: 'png' }).catch(() => ({}));
        if (data) {
            const file = path.join(require('os').tmpdir(), 'failed-demo.png');
            fs.writeFileSync(file, Buffer.from(data, 'base64'));
            console.error(`The window when it failed: ${file}`);
        }
        await recorder.stop().then(undefined, () => undefined);
        throw error;
    } finally {
        window.close();
        // The documents were changed; saving them keeps VS Code from asking on the way out.
        await attempt('workbench.action.files.saveAll');
        await attempt('workbench.action.closeAllEditors');
    }
};
