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
    fs.writeFileSync(path.join(profile, 'User', 'settings.json'), JSON.stringify(settings, null, 2));

    // dsc is started from here, so what it leaves behind stays out of the repository.
    process.chdir(workspace);

    try {
        await runTests({
            vscodeExecutablePath: findVsCode(),
            extensionDevelopmentPath: repo,
            extensionTestsPath: path.join(__dirname, 'docs-images', 'shots.js'),
            extensionTestsEnv: {
                DSC_DOCS_CDP_PORT: port,
                DSC_DOCS_OUT: outDir,
                DSC_DOCS_WORKSPACE: workspace,
                DSC_DOCS_ONLY: process.argv.slice(2).join(','),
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
