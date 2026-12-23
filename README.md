# Desired State Configuration Completion extension for Visual Studio Code

A [Visual Studio Code](https://code.visualstudio.com/) extension for authoring [Microsoft Desired State Configuration (DSC)](https://learn.microsoft.com/powershell/dsc/overview) configuration documents. It completes resource types, properties, values and expressions from the resources installed on your machine, reports problems while you type, and runs the document with `dsc` from the editor.

<p align="center">
  <img src="/.images/demo.gif" alt="Completing a registry resource in an empty document, fixing two validation warnings with quick fixes, and previewing the changes with What-if" width="750" height="500"/>
</p>

## Features

- **Suggestions**: resource types, properties at any depth, allowed values, the sections of a document, and inside `[...]` the functions, parameters, variables and resource instances
- **Validation**: unknown resources and properties, missing required properties, invalid values and expressions, missing included files, and parameters or variables that are never used, with quick fixes where the correction is clear
- **Hover**: descriptions of properties, resource types and functions, and the value an expression works out to
- **Expression highlighting**: functions, parameters, variables and brackets inside `[...]` get their own colors
- **Run from the editor**: get, test, preview (what-if), apply and export a configuration, and preview the resolved document
- **Adapters**: resources that an adapter provides (PowerShell, WMI and others) are discovered too
- **YAML and JSON**: works in `.dsc.yaml`, `.dsc.yml`, `.dsc.config.yaml`, `.dsc.config.yml`, `.dsc.json` and `.dsc.config.json` files

See [Features in VS Code](docs/reference/vs-code-features.md) and [Commands in VS Code](docs/reference/vs-code-commands.md) for the details.

## Get started

You need [Microsoft DSC](https://github.com/PowerShell/DSC/tree/main) with `dsc` in your `PATH` (or pointed to with `dsc.path`), and VS Code 1.108.0 or later.

1. Install this extension from the VS Code Marketplace
2. Create a file that ends with `.dsc.yaml` or `.dsc.config.yaml`
3. In the empty file, press **Ctrl+Space** and pick **DSC configuration document**
4. Press **Ctrl+Space** after `type:` to see the resources on your machine

The tutorial [Write your first document in VS Code](docs/tutorials/write-your-first-document-in-vs-code.md) walks through a first document, from the empty file to running it.

## Other editors and AI agents

The suggestions, problems and hover come from a language server that is also published on its own. Any editor or agent that speaks the [Language Server Protocol](https://microsoft.github.io/language-server-protocol/) can use it:

```sh
npm install -g @libredsc/dsc-language-server
```

There are guides for [Neovim](docs/how-to/use-with-neovim.md), [Helix](docs/how-to/use-with-helix.md), [Zed](docs/how-to/use-with-zed.md), [JetBrains editors](docs/how-to/use-with-jetbrains.md), [Claude Code](docs/how-to/use-with-claude-code.md) and [GitHub Copilot CLI](docs/how-to/use-with-copilot-cli.md). [Editors and agents](docs/reference/editors.md) lists which of them were tried, and with which version.

In VS Code you install nothing extra: the extension carries its own copy of the server.

## Documentation

The documentation is a website: [libredsc.github.io/dsc-vscode-completion](https://libredsc.github.io/dsc-vscode-completion/). The same pages are in [`docs`](docs/index.md), organized by what you need:

| When you want to        | Read                                                                                                                                                                                     |
|-------------------------|------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| Learn by doing          | [Write your first document in VS Code](docs/tutorials/write-your-first-document-in-vs-code.md), [Check your first document outside VS Code](docs/tutorials/check-your-first-document.md) |
| Get something done      | [Run a document from VS Code](docs/how-to/run-a-document-from-vs-code.md), [Change the settings](docs/how-to/change-the-settings.md), [Troubleshoot](docs/how-to/troubleshoot.md)        |
| Look something up       | [Settings](docs/reference/settings.md), [Commands in VS Code](docs/reference/vs-code-commands.md), [Language server features](docs/reference/language-server-features.md)                |
| Understand how it works | [How the language server works](docs/explanation/how-the-language-server-works.md), [Expression values](docs/explanation/expression-values.md)                                           |

## About

Microsoft DSC is designed as a platform without a *current domain-specific language (DSL)*, allowing configurations to be authored in standard YAML/JSON documents. While this provides flexibility and tool-agnostic design, it can make authoring configurations more challenging without IDE support.

This extension is an **experimental project** created to enhance the DSC authoring experience by bringing IDE-level autocompletion and IntelliSense to configuration documents. It helps bridge the gap between DSC's platform approach and the developer experience of traditional configuration management tools with dedicated languages.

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

The documentation in `docs` is published as a website with [Zensical](https://zensical.org/). To preview it, run `pip install -r requirements-docs.txt` and then `zensical serve`. `zensical.toml` has the navigation, `docs/stylesheets/night-console.css` the house style and `overrides/home.html` the home page. A push to `main` that changes the documentation publishes the site with the `Documentation` workflow. The pictures of VS Code in the pages are taken by a script: `npm run compile` and then `npm run docs:images` starts VS Code Insiders with an empty profile and writes them to `docs/assets/images/vscode`. To keep the resources of your own computer out of the pictures, name a folder that has `dsc` and its resources: `npm run docs:images -- --resources <folder>`.

The console on the home page of the site is an editor in front of the language server itself, which runs in the browser in a web worker. `npm run build:playground` builds it: the server from `src/browser/server.ts`, with the modules that start `dsc` or read files swapped for the stand-ins in `src/browser`, and the page code from `playground/editor.js`. A browser can't start `dsc`, so the resources come from `docs/assets/playground/snapshot.json`; `npm run docs:snapshot -- --resources <folder>` takes a new one from a folder that has `dsc` and its resources.

To debug, press F5 for the extension, then run **Attach to Language Server** to step through the server. `src/data/builtinFunctions.json` is generated from a clone of [PowerShell/DSC](https://github.com/PowerShell/DSC) with `node scripts/generate-builtin-functions.js <path-to-clone>`.

## Questions, Issues, and Contributions

- If you come across a problem with the extension, please [file an issue](https://github.com/LibreDsc/dsc-vscode-completion/issues)
- Contributions are always welcome and all feedback is appreciated and welcome!
