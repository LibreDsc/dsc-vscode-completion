#!/usr/bin/env node
/*
 * Records the demo of the README, .images/demo.gif.
 *
 *   npm run compile
 *   node scripts/capture-demo-gif.js
 *
 * It starts VS Code Insiders with an empty profile and only this extension,
 * writes a document from an empty file, fixes a few problems, writes an
 * expression and previews what the document turns into. While that happens it
 * saves a picture of the window about twelve times a second, and at the end
 * ffmpeg turns the pictures into the GIF.
 *
 * What happens in the window is in scripts/docs-images/demo.js.
 *
 * Needs: VS Code Insiders, dsc in PATH and ffmpeg in PATH. To use another
 * build of VS Code, set VSCODE_EXECUTABLE to its executable; to use an ffmpeg
 * that is not in PATH, set FFMPEG to its executable.
 *
 * The suggestions in the demo are the resources dsc finds, and on a computer
 * that is used for work that is a long and personal list. To record with the
 * resources of one folder only, name a folder that has dsc and its resources:
 *
 *   node scripts/capture-demo-gif.js --resources C:\path\to\dsc
 *
 * dsc is then started from that folder, with DSC_RESOURCE_PATH set to it, a
 * PATH with nothing but that folder and Windows, and an empty folder for what
 * dsc and the extension remember between runs.
 *
 * The demo needs Microsoft.Windows/Registry and Microsoft.Windows/Service, so
 * it is recorded on Windows. Nothing on the computer changes: the only run
 * commands it uses are Resolve and What-if.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { runTests } = require('@vscode/test-electron');

const repo = path.resolve(__dirname, '..');
const gif = path.join(repo, '.images', 'demo.gif');
const port = process.env.DSC_DEMO_CDP_PORT || '9341';
const ffmpeg = process.env.FFMPEG || 'ffmpeg';
const FPS = 12;

// ffmpeg is looked up in the PATH of this moment, not in the one dsc gets.
const ownEnvironment = { ...process.env };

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

/** Reads `--resources <folder>` from the command line. */
function readArguments(argv) {
    const result = { resources: process.env.DSC_DOCS_RESOURCES };
    for (let index = 0; index < argv.length; index++) {
        if (argv[index] === '--resources') {
            result.resources = argv[++index];
        } else if (argv[index].startsWith('--resources=')) {
            result.resources = argv[index].slice('--resources='.length);
        } else {
            throw new Error(`Unknown argument: ${argv[index]}`);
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

// What the window looks like: the default dark theme, nothing in it that is
// not about the document, and nothing that types along with the demo.
const settings = {
    'workbench.colorTheme': 'Default Dark Modern',
    'workbench.startupEditor': 'none',
    'workbench.tips.enabled': false,
    'workbench.layoutControl.enabled': false,
    'workbench.editor.empty.hint': 'hidden',
    'workbench.editor.enablePreview': false,
    'workbench.secondarySideBar.defaultVisibility': 'hidden',
    'workbench.activityBar.location': 'hidden',
    'window.commandCenter': false,
    'window.titleBarStyle': 'custom',
    'window.menuBarVisibility': 'hidden',
    'window.title': '${activeEditorShort}',
    'chat.commandCenter.enabled': false,
    'chat.disableAIFeatures': true,
    'editor.fontSize': 16,
    'editor.minimap.enabled': false,
    'editor.stickyScroll.enabled': false,
    'editor.inlineSuggest.enabled': false,
    'editor.cursorBlinking': 'solid',
    'editor.hover.delay': 100,
    'editor.suggest.showStatusBar': false,
    'editor.wordBasedSuggestions': 'off',
    'editor.autoClosingBrackets': 'never',
    'editor.autoClosingQuotes': 'never',
    'editor.autoSurround': 'never',
    'editor.occurrencesHighlight': 'off',
    'editor.smoothScrolling': false,
    'editor.lightbulb.enabled': 'off',
    'breadcrumbs.enabled': false,
    'git.enabled': false,
    'extensions.ignoreRecommendations': true,
    'security.workspace.trust.enabled': false,
    'telemetry.telemetryLevel': 'off',
    'update.mode': 'none',
    // Adapters take minutes to answer; nothing in the demo needs them.
    'dsc.discovery.adaptedResources': false,
};

/** Turns the pictures into the GIF: one palette for the whole demo, and only what changed in a frame. */
function encode(frames) {
    const filter = `fps=${FPS},split[a][b];[a]palettegen=stats_mode=diff:max_colors=256[p];[b][p]paletteuse=dither=none:diff_mode=rectangle`;
    const result = spawnSync(ffmpeg, [
        '-v', 'error', '-y',
        '-f', 'concat', '-safe', '0', '-i', path.join(frames, 'frames.ffconcat'),
        '-vf', filter, '-loop', '0', gif,
    ], { env: ownEnvironment, stdio: 'inherit' });
    if (result.error || result.status !== 0) {
        throw new Error(`ffmpeg could not write ${gif}${result.error ? `: ${result.error.message}` : ''}`);
    }
}

async function main() {
    if (!fs.existsSync(path.join(repo, 'out', 'extension.js'))) {
        throw new Error('out/extension.js is missing. Run "npm run compile" first.');
    }
    if (spawnSync(ffmpeg, ['-version'], { stdio: 'ignore' }).status !== 0) {
        throw new Error('ffmpeg was not found. Put it in PATH or set FFMPEG to its executable.');
    }

    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'dsc-demo-gif-'));
    const profile = path.join(work, 'profile');
    const workspace = path.join(work, 'dsc-demo');
    const frames = path.join(work, 'frames');
    fs.mkdirSync(path.join(profile, 'User'), { recursive: true });
    fs.mkdirSync(workspace, { recursive: true });
    fs.mkdirSync(frames, { recursive: true });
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
            extensionTestsPath: path.join(__dirname, 'docs-images', 'demo.js'),
            extensionTestsEnv: {
                DSC_DEMO_CDP_PORT: port,
                DSC_DEMO_FRAMES: frames,
                DSC_DEMO_WORKSPACE: workspace,
                DSC_DEMO_FPS: String(FPS),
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
        encode(frames);
    } finally {
        process.chdir(repo);
        try {
            fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
        } catch {
            console.warn(`Could not remove ${work}`);
        }
    }
    console.log(`The demo is in ${path.relative(repo, gif)} (${Math.round(fs.statSync(gif).size / 1024)} kB)`);
}

main().catch(error => {
    console.error(error.message || error);
    process.exit(1);
});
