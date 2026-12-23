/*
 * The editor on the home page of the documentation site.
 *
 * It is a CodeMirror editor in front of the DSC language server, which runs in
 * a web worker (src/browser/server.ts). The two talk the Language Server
 * Protocol, like any editor does with the server: this file is one more client.
 *
 * scripts/build-playground.js bundles it to docs/assets/playground/editor.js,
 * and docs/javascripts/playground-loader.js loads that on the home page.
 */
import { acceptCompletion, closeBrackets, closeBracketsKeymap, completionKeymap } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { yaml } from '@codemirror/lang-yaml';
import { HighlightStyle, bracketMatching, indentOnInput, indentUnit, syntaxHighlighting } from '@codemirror/language';
import { lintKeymap, setDiagnostics } from '@codemirror/lint';
import { LSPClient, LSPPlugin, hoverTooltips, serverCompletion, serverDiagnostics, signatureHelp } from '@codemirror/lsp-client';
import { EditorState, RangeSetBuilder } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, drawSelection, highlightActiveLine, keymap, lineNumbers } from '@codemirror/view';
import { tags } from '@lezer/highlight';

/** The name is what makes it a configuration document for the server. */
const DOCUMENT_URI = 'file:///playground/web.dsc.yaml';

/** What the editor starts with: an instance that misses a required property, so there is something to see. */
const DOCUMENT = `$schema: https://aka.ms/dsc/schemas/v3/bundled/config/document.json
resources:
  - name: Registry key
    type: Microsoft.Windows/Registry
    properties:
      valueName: Theme
`;

const SEVERITY = { 1: 'error', 2: 'warning', 3: 'info', 4: 'hint' };
/** The tag a server puts on something that is not used, which editors show faded. */
const UNNECESSARY = 1;

// ---------------------------------------------------------------------------
// The server
// ---------------------------------------------------------------------------

let client;
let status;
const statusListeners = new Set();

/** Starts the server in a worker, once, and returns the client that talks to it. */
function connect(workerUrl) {
    if (client) {
        return client;
    }
    const worker = new Worker(new URL(workerUrl, document.baseURI));
    const handlers = new Set();
    // The worker sends and takes the messages as objects, the client as text.
    worker.addEventListener('message', event => {
        const message = JSON.stringify(event.data);
        handlers.forEach(handler => handler(message));
    });
    worker.addEventListener('error', event => {
        setStatus({ state: 'error', error: event.message || 'The language server could not be started.' });
    });

    client = new LSPClient({
        rootUri: 'file:///playground',
        timeout: 10000,
        initializationOptions: {
            // The names of the server's own token types tell the outer brackets from the rest.
            expressionTokenTypes: true,
        },
        notificationHandlers: {
            'textDocument/publishDiagnostics': showDiagnostics,
            'dsc/status': (_client, params) => {
                setStatus(params);
                return true;
            },
        },
        extensions: [
            serverCompletion(),
            hoverTooltips(),
            signatureHelp(),
            // Its handler for problems comes after the one above; what it adds is that
            // changes are sent to the server while typing.
            serverDiagnostics(),
            { clientCapabilities: { textDocument: { publishDiagnostics: { dataSupport: true, tagSupport: { valueSet: [UNNECESSARY] } } } } },
        ],
    }).connect({
        send: message => worker.postMessage(JSON.parse(message)),
        subscribe: handler => handlers.add(handler),
        unsubscribe: handler => handlers.delete(handler),
    });
    return client;
}

function setStatus(next) {
    status = next;
    statusListeners.forEach(listener => listener(next));
}

/** What the bar above the editor says about the server. */
function describeStatus(current) {
    if (!current || current.state === 'idle' || current.state === 'loading') {
        return 'starting the language server…';
    }
    if (current.state === 'error') {
        return 'the resources could not be loaded';
    }
    const version = current.dscVersion ? `dsc ${current.dscVersion}` : 'dsc';
    return `${current.resourceCount} resources · snapshot of ${version}`;
}

// ---------------------------------------------------------------------------
// Problems, with their quick fixes
// ---------------------------------------------------------------------------

/**
 * Shows the problems the server found. The server sends the quick fixes of a problem along with
 * it, so they are offered right in the tooltip of the problem.
 */
function showDiagnostics(lsp, params) {
    const file = lsp.workspace.getFile(params.uri);
    if (!file || (params.version !== null && params.version !== undefined && params.version !== file.version)) {
        return true;
    }
    const view = file.getView();
    const plugin = view && LSPPlugin.get(view);
    if (!view || !plugin) {
        return true;
    }
    const position = at => plugin.unsyncedChanges.mapPos(plugin.fromPosition(at, plugin.syncedDoc));
    // The edits of a fix are for the text as it is now. Once the text has changed, by a fix or by
    // typing, they point at the wrong places: the server sends new problems with new fixes then.
    const checked = view.state.doc;
    const diagnostics = params.diagnostics.map(item => {
        const fixes = Array.isArray(item.data?.fixes) ? item.data.fixes : [];
        const diagnostic = {
            from: position(item.range.start),
            to: position(item.range.end),
            severity: SEVERITY[item.severity ?? 1],
            message: item.message,
            source: item.code ? `dsc(${item.code})` : 'dsc',
            markClass: item.tags?.includes(UNNECESSARY) ? 'ld-unnecessary' : undefined,
        };
        diagnostic.actions = fixes.map(fix => {
            const edits = fix.edits.map(edit => ({
                from: position(edit.range.start),
                to: position(edit.range.end),
                insert: edit.newText,
            }));
            return {
                name: fix.title,
                apply(target) {
                    // A second click on the button, which is still there for a moment, does nothing.
                    if (target.state.doc !== checked) {
                        return;
                    }
                    const changes = target.state.changes(edits);
                    target.dispatch({ changes, selection: afterInserted(edits, changes), userEvent: 'input.quickfix' });
                    ignoreNextClick(target);
                    // The problem is solved: it goes at once, and its tooltip with it. The others stay where they belong.
                    target.dispatch(setDiagnostics(target.state, diagnostics
                        .filter(other => other !== diagnostic)
                        .map(other => ({ ...other, from: changes.mapPos(other.from), to: changes.mapPos(other.to, -1) }))));
                    target.focus();
                },
            };
        });
        return diagnostic;
    });
    view.dispatch(setDiagnostics(view.state, diagnostics));
    return true;
}

/**
 * Where the cursor goes after a fix: behind what the fix wrote, before the line break it ends
 * with, so that a value can be typed right away. Undefined (the cursor stays) for a fix that
 * changes more than one place.
 */
function afterInserted(edits, changes) {
    if (edits.length !== 1 || !edits[0].insert) {
        return undefined;
    }
    const trailing = /[\r\n]*$/.exec(edits[0].insert)[0].length;
    return { anchor: changes.mapPos(edits[0].from, 1) - trailing };
}

/** How long after a fix a click in the editor is not taken: the time of a double click. */
const SECOND_CLICK_MS = 500;

/**
 * The button of a fix is gone the moment it is used, so the second click of a double click
 * would land on the text behind it and move the cursor there. For a moment, clicks do nothing.
 */
function ignoreNextClick(view) {
    const swallow = event => {
        event.preventDefault();
        event.stopPropagation();
    };
    view.dom.addEventListener('mousedown', swallow, true);
    setTimeout(() => view.dom.removeEventListener('mousedown', swallow, true), SECOND_CLICK_MS);
}

// ---------------------------------------------------------------------------
// The colors of an expression
// ---------------------------------------------------------------------------

const TOKEN_DELAY_MS = 250;

/**
 * Colors the parts of an expression. The server tells which part is what (semantic tokens); the
 * colors are in the stylesheet of the site, one class per kind of part.
 */
const expressionColors = ViewPlugin.fromClass(class {
    constructor(view) {
        this.view = view;
        this.decorations = Decoration.none;
        this.timer = undefined;
        this.asked = 0;
        this.onStatus = () => this.schedule(0);
        statusListeners.add(this.onStatus);
        this.schedule(0);
    }

    update(update) {
        if (update.docChanged) {
            this.decorations = this.decorations.map(update.changes);
            this.schedule(TOKEN_DELAY_MS);
        }
    }

    schedule(delay) {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => this.ask(), delay);
    }

    async ask() {
        const plugin = LSPPlugin.get(this.view);
        if (!plugin) {
            return;
        }
        const asked = ++this.asked;
        const text = this.view.state.doc;
        try {
            await plugin.client.initializing;
            const legend = plugin.client.serverCapabilities?.semanticTokensProvider?.legend?.tokenTypes;
            if (!legend) {
                return;
            }
            plugin.client.sync();
            const result = await plugin.client.request('textDocument/semanticTokens/full', { textDocument: { uri: plugin.uri } });
            // An answer for a text that has changed since is thrown away: the next one is on its way.
            if (asked !== this.asked || this.view.state.doc !== text) {
                return;
            }
            this.decorations = decorate(text, result?.data ?? [], legend);
            this.view.dispatch({});
        } catch {
            // No colors this time.
        }
    }

    destroy() {
        clearTimeout(this.timer);
        statusListeners.delete(this.onStatus);
    }
}, { decorations: plugin => plugin.decorations });

/** Turns the numbers of the protocol (five per token, relative to the token before) into marks. */
function decorate(text, data, legend) {
    const builder = new RangeSetBuilder();
    let line = 0;
    let character = 0;
    for (let index = 0; index + 4 < data.length; index += 5) {
        line += data[index];
        character = data[index] === 0 ? character + data[index + 1] : data[index + 1];
        if (line + 1 > text.lines) {
            break;
        }
        const from = text.line(line + 1).from + character;
        const to = Math.min(from + data[index + 2], text.length);
        if (to > from) {
            builder.add(from, to, Decoration.mark({ class: `ld-token-${legend[data[index + 3]]}` }));
        }
    }
    return builder.finish();
}

// ---------------------------------------------------------------------------
// The look: the console of the house style
// ---------------------------------------------------------------------------

const theme = EditorView.theme({
    '&': { color: '#cfe0ec', backgroundColor: 'transparent', fontSize: '0.66rem' },
    '&.cm-focused': { outline: 'none' },
    '.cm-scroller': { fontFamily: 'var(--md-code-font-family)', lineHeight: '1.7', overflow: 'auto' },
    '.cm-content': { padding: '0.7rem 0', caretColor: 'var(--ld-amber)' },
    '.cm-gutters': { backgroundColor: 'transparent', color: '#4d6579', border: 'none' },
    '.cm-lineNumbers .cm-gutterElement': { padding: '0 0.7rem 0 0.9rem' },
    '.cm-activeLine': { backgroundColor: 'rgba(143, 166, 184, 0.06)' },
    '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--ld-amber)' },
    '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, ::selection': {
        backgroundColor: 'rgba(60, 196, 207, 0.25)',
    },
    '.cm-matchingBracket': { backgroundColor: 'rgba(249, 178, 51, 0.2)', outline: 'none' },

    '.cm-lintRange-error': { backgroundImage: 'none', textDecoration: 'underline wavy var(--ld-coral)', textUnderlineOffset: '0.25em' },
    '.cm-lintRange-warning': { backgroundImage: 'none', textDecoration: 'underline wavy var(--ld-amber)', textUnderlineOffset: '0.25em' },
    '.cm-lintRange-info, .cm-lintRange-hint': { backgroundImage: 'none', textDecoration: 'underline dotted var(--ld-mist)', textUnderlineOffset: '0.25em' },
    '.ld-unnecessary': { opacity: '0.55', textDecoration: 'none' },

    '.cm-tooltip': {
        backgroundColor: 'var(--ld-raise)',
        color: '#e6eef4',
        border: '1px solid var(--ld-line)',
        borderRadius: '0.3rem',
        fontSize: '0.64rem',
        maxWidth: 'min(28rem, 90vw)',
    },
    '.cm-tooltip.cm-tooltip-autocomplete > ul': { fontFamily: 'var(--md-code-font-family)', maxHeight: '11rem' },
    '.cm-tooltip.cm-tooltip-autocomplete > ul > li': { padding: '0.1rem 0.5rem' },
    '.cm-tooltip-autocomplete ul li[aria-selected]': { backgroundColor: '#1a4a63', color: '#ffffff' },
    '.cm-completionDetail': { color: 'var(--ld-mist)', fontStyle: 'normal' },
    '.cm-completionMatchedText': { color: 'var(--ld-teal)', textDecoration: 'none' },
    '.cm-completionInfo': { padding: '0.4rem 0.6rem' },
    '.cm-tooltip-hover, .cm-lsp-hover-tooltip, .cm-lsp-signature-tooltip': { padding: '0.3rem 0.6rem' },
    '.cm-tooltip p': { margin: '0.3rem 0' },
    '.cm-tooltip code': { fontFamily: 'var(--md-code-font-family)', color: 'var(--ld-amber)', background: 'none', border: 'none', padding: '0' },
    '.cm-tooltip pre': { margin: '0.3rem 0', background: 'none', whiteSpace: 'pre-wrap' },
    '.cm-tooltip hr': { border: 'none', borderTop: '1px solid var(--ld-line)', margin: '0.4rem 0' },
    '.cm-tooltip a': { color: 'var(--ld-teal)' },
    // A problem in a tooltip: the message, what reported it, and its quick fixes on a row of their own.
    '.cm-diagnostic': {
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'flex-start',
        gap: '0.15rem',
        padding: '0.45rem 0.7rem',
        borderLeft: '3px solid var(--ld-amber)',
        marginLeft: '0',
        whiteSpace: 'normal',
    },
    '.cm-diagnostic-error': { borderLeftColor: 'var(--ld-coral)' },
    '.cm-diagnostic-info, .cm-diagnostic-hint': { borderLeftColor: 'var(--ld-mist)' },
    '.cm-diagnosticText': { lineHeight: '1.5' },
    '.cm-diagnosticSource': { order: '1', color: 'var(--ld-mist)', opacity: '1', fontFamily: 'var(--md-code-font-family)', fontSize: '0.9em' },
    '.cm-diagnosticAction': {
        order: '2',
        font: 'inherit',
        fontWeight: '500',
        lineHeight: '1.4',
        margin: '0.35rem 0.4rem 0.1rem 0',
        padding: '0.2rem 0.65rem',
        color: '#3a2600',
        backgroundColor: 'var(--ld-amber)',
        border: 'none',
        borderRadius: '0.25rem',
        cursor: 'pointer',
    },
    '.cm-diagnosticAction:hover, .cm-diagnosticAction:focus-visible': { backgroundColor: '#ffc65c' },
    // The hover of the server and a problem can share one tooltip; a line keeps them apart.
    '.cm-tooltip-section:not(:first-child)': { borderTop: '1px solid var(--ld-line)' },
}, { dark: true });

const yamlColors = HighlightStyle.define([
    { tag: [tags.propertyName, tags.definition(tags.propertyName)], color: 'var(--ld-teal)' },
    { tag: [tags.string, tags.content, tags.attributeValue], color: '#e6eef4' },
    { tag: [tags.number, tags.bool, tags.null, tags.keyword, tags.atom], color: 'var(--ld-coral)' },
    { tag: [tags.comment, tags.meta], color: '#6f8799' },
    { tag: [tags.punctuation, tags.separator, tags.operator], color: 'var(--ld-mist)' },
]);

// ---------------------------------------------------------------------------
// The editor
// ---------------------------------------------------------------------------

let mounted;

/**
 * Puts the editor in the console of the home page. `host` names the worker in `data-worker`, and
 * has the place for the editor (`[data-editor-body]`) and for the status (`[data-editor-status]`).
 */
export function mount(host) {
    // The page was shown again (the site swaps pages without loading them): the editor of last time is gone.
    mounted?.destroy();

    const body = host.querySelector('[data-editor-body]');
    const statusLine = host.querySelector('[data-editor-status]');
    const lsp = connect(host.dataset.worker);

    const showStatus = current => {
        if (statusLine) {
            statusLine.textContent = describeStatus(current);
        }
    };
    statusListeners.add(showStatus);
    showStatus(status);

    const view = new EditorView({
        doc: DOCUMENT,
        extensions: [
            lineNumbers(),
            history(),
            drawSelection(),
            highlightActiveLine(),
            indentOnInput(),
            bracketMatching(),
            closeBrackets(),
            EditorState.tabSize.of(2),
            indentUnit.of('  '),
            yaml(),
            syntaxHighlighting(yamlColors),
            theme,
            keymap.of([
                // Tab takes a suggestion, as in VS Code. Without a list it does what it does on the rest of the page.
                { key: 'Tab', run: acceptCompletion },
                ...closeBracketsKeymap,
                ...completionKeymap,
                ...lintKeymap,
                ...historyKeymap,
                ...defaultKeymap,
            ]),
            lsp.plugin(DOCUMENT_URI, 'yaml'),
            expressionColors,
            EditorView.contentAttributes.of({
                'aria-label': 'A DSC configuration document you can edit. The language server suggests and checks as you type.',
                // It is code: writing aids of the browser and of extensions have nothing to check here.
                spellcheck: 'false',
                autocorrect: 'off',
                autocapitalize: 'off',
                'data-gramm': 'false',
                'data-gramm_editor': 'false',
                'data-enable-grammarly': 'false',
            }),
        ],
    });

    body.replaceChildren(view.dom);
    host.classList.add('ld-console--live');

    mounted = {
        destroy() {
            statusListeners.delete(showStatus);
            view.destroy();
        },
    };
    return mounted;
}
