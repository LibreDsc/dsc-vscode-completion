# Desired State Configuration Completion: VS Code extension and language server

Suggestions, checks and hover for [Microsoft Desired State Configuration (DSC)][01] configuration documents, from the resources installed on your machine. This repository has two things that are released together, with the same version:

- **A [Visual Studio Code][02] extension**, [Desired State Configuration Completion][03]. It completes resource types, properties, values and expressions, reports problems while you type, and runs the document with `dsc` from the editor.
- **A language server**, [`@libredsc/dsc-language-server`][04]. It is where the suggestions, checks and hover of the extension come from, and it gives them to any other editor or AI agent that speaks the [Language Server Protocol][05].

<p align="center">
  <img src="/.images/demo.gif" alt="Completing a registry resource in an empty document, fixing three problems with quick fixes, writing an expression with suggestions and reading its value on hover, then previewing the resolved document and the changes with What-if" width="750" height="500"/>
</p>

## Features

- **Suggestions**: resource types, properties at any depth, allowed values, the sections of a document, and inside `[...]` the functions, parameters, variables and resource instances
- **Validation**: unknown resources and properties, missing required properties, invalid values and expressions, missing included files, and parameters or variables that are never used, with quick fixes where the correction is clear
- **Hover**: descriptions of properties, resource types and functions, and the value an expression works out to
- **Expression highlighting**: functions, parameters, variables and brackets inside `[...]` get their own colors
- **Run from the editor**: get, test, preview (what-if), apply and export a configuration, and preview the resolved document
- **Adapters**: resources that an adapter provides (PowerShell, WMI and others) are discovered too
- **YAML and JSON**: works in `.dsc.yaml`, `.dsc.yml`, `.dsc.config.yaml`, `.dsc.config.yml`, `.dsc.json` and `.dsc.config.json` files

Everything in this list but **Run from the editor** comes from the language server, so other editors and agents have it too, as far as they support it. See [Features in VS Code][06] and [Commands in VS Code][07] for the details in VS Code, and [Language server features][08] for what the server answers to any client.

## Get started in VS Code

You need [Microsoft DSC][09] with `dsc` in your `PATH` (or pointed to with `dsc.path`), and VS Code 1.108.0 or later.

1. Install the extension from the [VS Code Marketplace][03]
2. Create a file that ends with `.dsc.yaml` or `.dsc.config.yaml`
3. In the empty file, press **Ctrl+Space** and pick **DSC configuration document**
4. Press **Ctrl+Space** after `type:` to see the resources on your machine

The tutorial [Write your first document in VS Code][10] walks through a first document, from the empty file to running it.

## Other editors and AI agents

The language server is published on its own, for every editor or agent that speaks the Language Server Protocol. It needs [Node.js][11] 22 or later and `dsc` in your `PATH`:

```sh
npm install -g @libredsc/dsc-language-server
```

[Install the language server][12] has the details. There are guides for [Neovim][13], [Helix][14], [Zed][15], [JetBrains editors][16], [Claude Code][17] and [GitHub Copilot CLI][18]. [Editors and agents][19] lists which of them were tried, and with which version.

In VS Code you install nothing extra: the extension carries its own copy of the server.

## Documentation

The documentation is a website, [libredsc.github.io/dsc-vscode-completion][20], organized by what you need:

| When you want to        | Read                                                                                        |
| ----------------------- | ------------------------------------------------------------------------------------------- |
| Learn by doing          | [Write your first document in VS Code][10], [Check your first document outside VS Code][21] |
| Get something done      | [Run a document from VS Code][22], [Change the settings][23], [Troubleshoot][24]            |
| Look something up       | [Settings][25], [Commands in VS Code][07], [Language server features][08]                   |
| Understand how it works | [How the language server works][26], [Expression values][27]                                |

## About

Microsoft DSC is designed as a platform without a *current domain-specific language (DSL)*, allowing configurations to be authored in standard YAML/JSON documents. While this provides flexibility and tool-agnostic design, it can make authoring configurations more challenging without IDE support.

This is an **experimental project** created to enhance the DSC authoring experience by bringing IDE-level autocompletion and IntelliSense to configuration documents. It started as a VS Code extension; the language server came later, to give other editors and AI agents the same help. It helps bridge the gap between DSC's platform approach and the developer experience of traditional configuration management tools with dedicated languages.

## Development

```sh
npm install
npm run compile      # bundle the extension and the language server into out/
npm run lint
npm run typecheck
npm run test:unit    # unit and language server tests, no VS Code needed
```

The code is in two parts that are bundled separately:

- **The language server** (`src/server`, bundled as `out/server.js`) answers the editor. It is built on the language features in `src/language` and on what `src/discovery` finds out about the installed `dsc`. None of it depends on the VS Code API, which is what makes it testable with plain mocha; `test/server.test.ts` starts the server and talks to it over standard input and output.
- **The extension** (`src/extension.ts`, bundled as `out/extension.js`) starts the server with `vscode-languageclient` and has what belongs to VS Code: the run commands (`src/commands`), the status bar (`src/ui`) and the views that show what `dsc` returned.

`src/protocol.ts` lists what the two agree on beyond the protocol itself: the `dsc/status` notification, the `dsc/runContext` request, the server commands and the options a client can pass at start-up.

The same server bundle is published to npm as `@libredsc/dsc-language-server` from the `server` folder, which holds the package manifest and the command. `./build.ps1 -Package` builds both the `.vsix` and the npm package, and the two always have the same version.

The documentation in `docs` is published as a website with [Zensical][28]. To preview it, run `pip install -r requirements-docs.txt` and then `zensical serve`. `zensical.toml` has the navigation, `docs/stylesheets/night-console.css` the house style and `overrides/home.html` the home page. A push to `main` that changes the documentation publishes the site with the `Documentation` workflow. The pictures of VS Code in the pages are taken by a script: `npm run compile` and then `npm run docs:images` starts VS Code Insiders with an empty profile and writes them to `docs/assets/images/vscode`. To keep the resources of your own computer out of the pictures, name a folder that has `dsc` and its resources: `npm run docs:images -- --resources <folder>`. The demo at the top of this page is recorded the same way: `npm run docs:demo` plays it in VS Code Insiders and writes `.images/demo.gif`. It needs `ffmpeg` in your `PATH` and takes `--resources <folder>` too.

The console on the home page of the site is an editor in front of the language server itself, which runs in the browser in a web worker. `npm run build:playground` builds it: the server from `src/browser/server.ts`, with the modules that start `dsc` or read files swapped for the stand-ins in `src/browser`, and the page code from `playground/editor.js`. A browser can't start `dsc`, so the resources come from `docs/assets/playground/snapshot.json`; `npm run docs:snapshot -- --resources <folder>` takes a new one from a folder that has `dsc` and its resources.

To debug, press F5 for the extension, then run **Attach to Language Server** to step through the server. `src/data/builtinFunctions.json` is generated from a clone of [PowerShell/DSC][29] with `node scripts/generate-builtin-functions.js <path-to-clone>`.

## Questions, issues, and contributions

- If you come across a problem with the extension or the language server, please [file an issue][30]
- Contributions are always welcome and all feedback is appreciated and welcome!

<!-- Link reference definitions -->
[01]: https://learn.microsoft.com/powershell/dsc/overview
[02]: https://code.visualstudio.com/
[03]: https://marketplace.visualstudio.com/items?itemName=LibreDsc.dsc-vscode-completion-provider
[04]: https://www.npmjs.com/package/@libredsc/dsc-language-server
[05]: https://microsoft.github.io/language-server-protocol/
[06]: https://libredsc.github.io/dsc-vscode-completion/reference/vs-code-features/
[07]: https://libredsc.github.io/dsc-vscode-completion/reference/vs-code-commands/
[08]: https://libredsc.github.io/dsc-vscode-completion/reference/language-server-features/
[09]: https://github.com/PowerShell/DSC/tree/main
[10]: https://libredsc.github.io/dsc-vscode-completion/tutorials/write-your-first-document-in-vs-code/
[11]: https://nodejs.org/
[12]: https://libredsc.github.io/dsc-vscode-completion/how-to/install-the-language-server/
[13]: https://libredsc.github.io/dsc-vscode-completion/how-to/use-with-neovim/
[14]: https://libredsc.github.io/dsc-vscode-completion/how-to/use-with-helix/
[15]: https://libredsc.github.io/dsc-vscode-completion/how-to/use-with-zed/
[16]: https://libredsc.github.io/dsc-vscode-completion/how-to/use-with-jetbrains/
[17]: https://libredsc.github.io/dsc-vscode-completion/how-to/use-with-claude-code/
[18]: https://libredsc.github.io/dsc-vscode-completion/how-to/use-with-copilot-cli/
[19]: https://libredsc.github.io/dsc-vscode-completion/reference/editors/
[20]: https://libredsc.github.io/dsc-vscode-completion/
[21]: https://libredsc.github.io/dsc-vscode-completion/tutorials/check-your-first-document/
[22]: https://libredsc.github.io/dsc-vscode-completion/how-to/run-a-document-from-vs-code/
[23]: https://libredsc.github.io/dsc-vscode-completion/how-to/change-the-settings/
[24]: https://libredsc.github.io/dsc-vscode-completion/how-to/troubleshoot/
[25]: https://libredsc.github.io/dsc-vscode-completion/reference/settings/
[26]: https://libredsc.github.io/dsc-vscode-completion/explanation/how-the-language-server-works/
[27]: https://libredsc.github.io/dsc-vscode-completion/explanation/expression-values/
[28]: https://zensical.org/
[29]: https://github.com/PowerShell/DSC
[30]: https://github.com/LibreDsc/dsc-vscode-completion/issues
