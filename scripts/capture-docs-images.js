#!/usr/bin/env node
/*
 * Takes the pictures of VS Code that the documentation shows.
 *
 *   npm run compile
 *   node scripts/capture-docs-images.js
 *
 * It starts VS Code Insiders with an empty profile and only this extension,
 * opens sample documents in a temporary folder, shows a suggestion list, a
 * hover, a quick fix and the results of a few runs, and saves a PNG of the
 * window each time in docs/assets/images/vscode.
 *
 * What happens in the window is in scripts/docs-images/shots.js.
 *
 * Needs: VS Code Insiders, and dsc in PATH. To use another build of VS Code,
 * set VSCODE_EXECUTABLE to its executable.
 *
 * The suggestions in the pictures are the resources dsc finds, and on a
 * computer that is used for work that is a long and personal list. To take the
 * pictures with the resources of one folder only, name a folder that has
 * dsc and its resources:
 *
 *   node scripts/capture-docs-images.js --resources C:\path\to\dsc
 *
 * dsc is then started from that folder, with DSC_RESOURCE_PATH set to it, a
 * PATH with nothing but that folder and Windows, and an empty folder for what
 * dsc and the extension remember between runs.
 *
 * Names after the options take only those pictures:
 *
 *   node scripts/capture-docs-images.js --resources C:\path\to\dsc hover get
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { runTests } = require('@vscode/test-electron');

const repo = path.resolve(__dirname, '..');
const outDir = path.join(repo, 'docs', 'assets', 'images', 'vscode');
const port = process.env.DSC_DOCS_CDP_PORT || '9339';

function findVsCode() {
    const candidates = [
        process.env.VSCODE_EXECUTABLE,
        process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', 'Microsoft VS Code Insiders', 'Code - Insiders.exe'),
        'C:/Program Files/Microsoft VS Code Insiders/Code - Insiders.exe',
        '/Applications/Visual Studio Code - Insiders.app/Contents/MacOS/Electron',
        '/usr/share/code-insiders/code-insiders',
    ].filter(Boolean);
    const found = candidates.find(candidate => fs.existsSync(candidate));
    if (!found) {
        throw new Error(`VS Code Insiders was not found. Set VSCODE_EXECUTABLE. Looked in:\n  ${candidates.join('\n  ')}`);
    }
    return found;
}

// What the window looks like: the default dark theme, and nothing in it that
// is not about the document.
/** Reads `--resources <folder>` and the names of the shots from the command line. */
function readArguments(argv) {
    const result = { resources: process.env.DSC_DOCS_RESOURCES, shots: [] };
    for (let index = 0; index < argv.length; index++) {
        if (argv[index] === '--resources') {
            result.resources = argv[++index];
        } else if (argv[index].startsWith('--resources=')) {
            result.resources = argv[index].slice('--resources='.length);
        } else {
            result.shots.push(argv[index]);
        }
    }
    return result;
}

/**
 * Makes dsc see the resources of one folder only. VS Code is started with this
 * environment and hands it to the language server and to dsc.
 */
function isolateDsc(folder, work) {
    const exe = path.join(folder, process.platform === 'win32' ? 'dsc.exe' : 'dsc');
    if (!fs.existsSync(exe)) {
        throw new Error(`There is no dsc in ${folder}. Name the folder that has dsc and its resources.`);
    }
    // process.env finds PATH whatever its case, so there is never a second one.
    process.env.DSC_RESOURCE_PATH = folder;
    if (process.platform === 'win32') {
        const windows = process.env.SystemRoot || 'C:\\Windows';
        process.env.PATH = [folder, path.join(windows, 'System32'), windows, path.join(windows, 'System32', 'WindowsPowerShell', 'v1.0')].join(';');
        // Where dsc and the extension keep what they found. An empty one, so nothing
        // of the computer comes back in, and nothing of this run stays behind.
        process.env.LOCALAPPDATA = path.join(work, 'localappdata');
        fs.mkdirSync(process.env.LOCALAPPDATA, { recursive: true });
    } else {
        process.env.PATH = [folder, '/usr/bin', '/bin'].join(':');
        process.env.HOME = path.join(work, 'home');
        fs.mkdirSync(process.env.HOME, { recursive: true });
    }
    return exe;
}

const settings = {
    'workbench.colorTheme': 'Default Dark Modern',
    'workbench.startupEditor': 'none',
    'workbench.tips.enabled': false,
    'workbench.layoutControl.enabled': false,
    'workbench.editor.empty.hint': 'hidden',
    'workbench.editor.enablePreview': false,
    'workbench.secondarySideBar.defaultVisibility': 'hidden',
    'window.commandCenter': false,
    'window.titleBarStyle': 'custom',
    'window.menuBarVisibility': 'compact',
    'chat.commandCenter.enabled': false,
    'chat.disableAIFeatures': true,
    'editor.fontSize': 14,
    'editor.minimap.enabled': false,
    'editor.stickyScroll.enabled': false,
    'editor.inlineSuggest.enabled': false,
    'editor.cursorBlinking': 'solid',
    'editor.hover.delay': 100,
    'editor.suggest.showStatusBar': false,
    'breadcrumbs.enabled': false,
    'git.enabled': false,
    'extensions.ignoreRecommendations': true,
    'security.workspace.trust.enabled': false,
    'telemetry.telemetryLevel': 'off',
    'update.mode': 'none',
    // Adapters take minutes to answer; none of the pictures needs them.
    'dsc.discovery.adaptedResources': false,
};

async function main() {
    if (!fs.existsSync(path.join(repo, 'out', 'extension.js'))) {
        throw new Error('out/extension.js is missing. Run "npm run compile" first.');
    }

    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'dsc-docs-images-'));
    const profile = path.join(work, 'profile');
    const workspace = path.join(work, 'dsc-demo');
    fs.mkdirSync(path.join(profile, 'User'), { recursive: true });
    fs.mkdirSync(workspace, { recursive: true });
    fs.mkdirSync(outDir, { recursive: true });
    const options = readArguments(process.argv.slice(2));
    const vscodeExecutablePath = findVsCode();
    if (options.resources) {
        settings['dsc.path'] = isolateDsc(path.resolve(options.resources), work);
        console.log(`dsc and its resources: ${path.resolve(options.resources)}`);
    }
    fs.writeFileSync(path.join(profile, 'User', 'settings.json'), JSON.stringify(settings, null, 2));

    // dsc is started from here, so what it leaves behind stays out of the repository.
    process.chdir(workspace);

    try {
        await runTests({
            vscodeExecutablePath,
            extensionDevelopmentPath: repo,
            extensionTestsPath: path.join(__dirname, 'docs-images', 'shots.js'),
            extensionTestsEnv: {
                DSC_DOCS_CDP_PORT: port,
                DSC_DOCS_OUT: outDir,
                DSC_DOCS_WORKSPACE: workspace,
                DSC_DOCS_ONLY: options.shots.join(','),
            },
            launchArgs: [
                workspace,
                '--disable-extensions',
                '--disable-workspace-trust',
                '--skip-welcome',
                '--skip-release-notes',
                `--user-data-dir=${profile}`,
                `--extensions-dir=${path.join(work, 'extensions')}`,
                `--remote-debugging-port=${port}`,
            ],
        });
    } finally {
        process.chdir(repo);
        try {
            fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
        } catch {
            console.warn(`Could not remove ${work}`);
        }
    }
    console.log(`Pictures are in ${path.relative(repo, outDir)}`);
}

main().catch(error => {
    console.error(error.message || error);
    process.exit(1);
});
