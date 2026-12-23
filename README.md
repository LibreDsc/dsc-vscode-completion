# Desired State Configuration Completion extension for Visual Studio Code

A [Visual Studio Code](https://code.visualstudio.com/) extension for authoring [Microsoft Desired State Configuration (DSC)](https://learn.microsoft.com/powershell/dsc/overview) configuration documents. It completes resource types, properties, values and expressions from the resources installed on your machine, reports problems while you type, and runs the document with `dsc` from the editor.

<p align="center">
  <img src="/.images/demo.gif" alt="Completing a registry resource in an empty document, fixing two validation warnings with quick fixes, and previewing the changes with What-if" width="750" height="500"/>
</p>

## Features

- **Resource type completion**: Auto-complete DSC resource types with snippets that include all properties or just required ones
- **Property completion**: IntelliSense for resource properties at any depth, including nested objects and arrays of objects, with type information and descriptions
- **Value completion**: Contextual suggestions for property values including enums, booleans, defaults and type hints
- **Document structure completion**: Top-level sections, resource instance keys such as `dependsOn` and `directives`, parameter types, the `allowedValues` of a parameter for its `defaultValue`, and `resourceId()` entries for `dependsOn`
- **Expression support**: Syntax highlighting, function completion and signature help inside `[...]`, plus the parameters, variables and resource instances the document defines. After `reference(resourceId(...)).` the properties of the referenced resource are completed
- **Validation**: Unknown resource types and properties, missing required properties, invalid values, undefined parameters and variables, and invalid expressions are reported as you type, with quick fixes where the correction is clear. Expressions are checked against the document: arguments of a kind the function doesn't accept, properties a referenced resource doesn't define, and a `reference()` to an instance that is missing from `dependsOn`. Paths in `Microsoft.DSC/Include` (`configurationFile` and `parametersFile`) are checked for missing files and paths that traverse above the document's folder. A `securityContext` that VS Code doesn't run in is marked. A parameter or variable that is never used is shown faded, with a quick fix that removes it
- **Document links**: Ctrl+click (Cmd+click on macOS) `configurationFile` and `parametersFile` in `Microsoft.DSC/Include` instances to open existing included files resolved relative to the document's folder
- **Hover**: Documentation for properties, resource types, functions, parameters, variables and the properties read from a `reference()`. In an expression, the hover also shows the value that the function, parameter or variable under the cursor works out to
- **Run from the editor**: Get, test, preview (what-if), apply and export a configuration, and compare the result side by side. Preview the resolved document to see what parameters, expressions, copy loops and includes turn into
- **Adapter support**: Discover and work with adapter-provided resources (PowerShell, WMI, etc.)
- **YAML and JSON**: Works in `.dsc.yaml`, `.dsc.yml`, `.dsc.config.yaml`, `.dsc.config.yml`, `.dsc.json` and `.dsc.config.json` files (including JSON with comments when opened in JSONC mode)

## About

Microsoft DSC is designed as a platform without a *current domain-specific language (DSL)*, allowing configurations to be authored in standard YAML/JSON documents. While this provides flexibility and tool-agnostic design, it can make authoring configurations more challenging without IDE support.

This extension is an **experimental project** created to enhance the DSC authoring experience by bringing IDE-level autocompletion and IntelliSense to configuration documents. It helps bridge the gap between DSC's platform approach and the developer experience of traditional configuration management tools with dedicated languages.

### How It Works

The suggestions, checks and hover come from a language server: a separate program that the extension starts when the first configuration document is opened, and that it talks to over the [Language Server Protocol](https://microsoft.github.io/language-server-protocol/). The extension itself keeps the run commands, the result views and the status bar.

Behind the scenes, the language server:

1. **Discovers resources**: Runs `dsc resource list` to find the resources on your system, then asks each adapter for the resources it provides
2. **Reads schemas and parses expressions**: Takes the JSON schema from the resource manifest when it is embedded, and asks `dsc` for the rest via `dsc server` (on DSC 3.3+, falling back to `dsc mcp` on 3.2.x or `dsc resource schema` when unavailable). When supported by the installed `dsc`, `dsc server` also parses configuration expressions for highlighting, validation, and hover, automatically falling back to the built-in parser when unsupported or unavailable
3. **Asks dsc about itself**: Uses `dsc function list` and `dsc schema` for the expression functions and the configuration document schema of the installed version, with bundled fallbacks for older versions
4. **Caches the result**: Stores what it found locally for fast activation (`%LocalAppData%\dsc\vscode-completion-cache.json` on Windows, `~/.dsc/vscode-completion-cache.json` on Linux and macOS)
5. **Stays up to date**: Refreshes in the background when the first configuration document is opened, and again when a resource manifest is added, changed or removed. Adapters are slow to answer, so they are asked again once a day or when you run `DSC: Refresh Resources`

Neither the language server nor `dsc` is started until a configuration document is opened, so other YAML and JSON files are not affected.

## Expression values

Hover a function in an expression to see what that call works out to, or the name in `parameters('...')` or `variables('...')` to see the value of that parameter or variable. This needs `dsc` 3.4.0-preview.5 or later and can be turned off with `dsc.hover.showValues`.

- The value is worked out by `dsc config resolve`. No resource is invoked and nothing on the computer changes.
- A parameters file next to the document is used, the same one the run commands pass along. The hover names the file when a value comes from it.
- Some values are only known when the document runs, and the hover says so: functions such as `envvar()` and `reference()` need the computer the document runs on, `copyIndex()` differs for every iteration of a copy loop, and a parameter may have no value yet.
- The value of a `secureString` or `secureObject` parameter is never shown. Neither is anything that reads one, or anything written inside the definition of a secure parameter or output.

## Command Palette

Open the Command Palette (Command+Shift+P on macOS and Ctrl+Shift+P on Windows/Linux) and use:

| Command                         | Description                                                                                                                                      |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `DSC: Get Current State`        | Run `dsc config get` for the open document and show the current state of every resource instance.                                                |
| `DSC: Test Desired State`       | Run `dsc config test` and compare the desired state with the actual state side by side.                                                          |
| `DSC: Preview Changes (What-If)`| Run `dsc config set --what-if` and show what applying the document would change. Nothing is changed.                                             |
| `DSC: Apply Configuration`      | Run `dsc config set` after you confirm. This changes the state of your computer.                                                                 |
| `DSC: Export Configuration`     | Run `dsc config export` and open the exported configuration in a new editor.                                                                     |
| `DSC: Preview Resolved Document`| Run `dsc config resolve` and show what the document turns into: parameters bound, expressions evaluated, copy loops expanded and included documents embedded. Nothing is invoked or changed. Needs `dsc` 3.4.0-preview.5 or later; the command is hidden on older versions. |
| `DSC: Refresh Resources`        | Rediscover resources, including adapter-provided ones. Use this after installing new DSC resources or PowerShell modules.                        |
| `DSC: Clear Cache`              | Clear the persistent resource cache and rediscover all resources. Use this if resources aren't appearing as expected.                            |
| `DSC: Show Commands`            | Show all of the above in one menu. The same menu opens from the DSC item in the status bar and the gear button in the editor title.              |
| `DSC: Show Log`                 | Open the **Microsoft DSC** output channel.                                                                                                       |

The run commands are also available as CodeLens links at the top of a configuration document. Each top-level resource instance has two more:

- **Get state** reads the current state of that instance on its own.
- **Insert current state** replaces the `properties` of the instance with its current state, which is a quick way to start from how the machine is configured today.

An unsaved document is passed to `dsc` as it is on screen. If the document declares parameters and a parameters file sits next to it (`<name>.dsc.parameters.yaml` or `<name>.parameters.yaml`, also `.yml` and `.json`), that file is passed along.

A document, or a single instance, can require a security context with `directives.securityContext`: `elevated` means it must be run as administrator (root on Linux and macOS), `restricted` means it must not be. `dsc` is started by VS Code and runs the same way, so when VS Code doesn't run the way the document requires, the `securityContext` line is marked and the run commands ask before they start. Start VS Code as administrator, or without administrator rights, to run such a document. `DSC: Preview Resolved Document` invokes nothing and runs either way.

The resolved preview is read-only and is not saved to disk. It contains the values the document was resolved with, including those of `secureString` and `secureObject` parameters, as plain text.

## Settings

| Setting                          | Default | Description                                                                                                                                      |
| -------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `dsc.path`                       | *empty* | Path to the `dsc` executable, or to the folder that contains it. Leave empty to find `dsc` in `PATH`.                                            |
| `dsc.discovery.adaptedResources` | `true`  | Ask adapters for the resources they provide. When turned off, adapted resources are not completed and unknown resource types are not reported.   |
| `dsc.discovery.useMcp`           | `true`  | Use the MCP server built into `dsc` to read resource schemas in bulk.                                                                            |
| `dsc.validation.enabled`         | `true`  | Report problems in configuration documents.                                                                                                      |
| `dsc.codeLens.enabled`           | `true`  | Show the run commands above configuration documents and resource instances.                                                                      |
| `dsc.semanticHighlighting.enabled` | `true` | Highlight DSC expressions (`[...]`) inside configuration documents. Token colors depend on your active VS Code theme and `editor.semanticHighlighting.enabled`. |
| `dsc.server.parseExpressions`      | `true` | Ask the installed `dsc` command to parse expressions for more accurate highlighting, errors, and hover information. Falls back to the built-in parser when disabled or unavailable. |
| `dsc.hover.showValues`           | `true`  | Show the value of an expression when hovering over a function, a parameter or a variable in it. Needs `dsc` 3.4.0-preview.5 or later.            |
| `dsc.run.traceLevel`             | `warn`  | Trace level passed to `dsc` when running a configuration. The messages appear in the **Microsoft DSC** output channel.                           |

## Requirements

- [Microsoft DSC](https://github.com/PowerShell/DSC/tree/main) must be installed and available in your PATH, or pointed to with `dsc.path`
- VS Code 1.108.0 or higher

## Getting Started

1. Install `dsc` on your system
2. Install this extension from the VS Code Marketplace
3. Open or create a DSC configuration file (`.dsc.config.yaml` or `.dsc.yaml`)
4. In an empty file, press Ctrl+Space and pick **DSC configuration document** for a starting point
5. Start typing `type:` to see available resources
6. Use IntelliSense (Ctrl+Space) to explore properties and values

## Troubleshooting

If you're experiencing issues with resource completion or the extension isn't working as expected, you can check the extension logs for diagnostic information.

### Viewing the Microsoft DSC Log

1. Open the **Output** panel in VS Code:
   - Press `Ctrl+Shift+U` (Windows/Linux) or `Cmd+Shift+U` (macOS)
   - Or go to **View** → **Output** from the menu
2. In the Output panel, click the dropdown menu on the right side
3. Select **Microsoft DSC** from the list of output channels
4. Review the log messages for any errors or warnings

The log will show:

- Resource discovery progress
- MCP connection status
- Schema fetching operations
- Cache operations
- The trace output of `dsc` for the configurations you run
- Any errors encountered during extension operations

### Common Issues

- **No resources appearing**: Run the `DSC: Refresh Resources` command from the Command Palette. If that doesn't help, run `DSC: Clear Cache` to start from scratch
- **A resource is reported as not found**: Resources provided by adapters are listed once a day. Run `DSC: Refresh Resources` after installing a PowerShell module with DSC resources
- **Extension not doing anything**: Ensure the file name ends with `.dsc.yaml`, `.dsc.yml`, `.dsc.config.yaml`, `.dsc.config.yml`, `.dsc.json` or `.dsc.config.json`
- **DSC not found**: Check that DSC is properly installed and available in your PATH by running `dsc --version` in a terminal, or set `dsc.path`
- **Problems reported twice**: If another extension validates the same file against the `$schema` of the document, you can turn this extension's validation off with `dsc.validation.enabled`
- **Expressions appear as plain strings**: Ensure `dsc.semanticHighlighting.enabled` is `true` and VS Code's `editor.semanticHighlighting.enabled` is not `false`. Exact token colors depend on your active theme (`Dark+`/`Dark Modern` and `Light+`/`Light Modern` differentiate more semantic token types than minimal themes)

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

### Using the language server outside VS Code

The language server doesn't need VS Code. Any editor or agent that speaks the [Language Server Protocol](https://microsoft.github.io/language-server-protocol/) can start it as a command and talk to it over standard input and output. It is tested with Node.js 22:

```sh
node out/server.js --stdio
```

It then behaves the same as inside VS Code, within what the client says it can do:

- **Which files**: a client may tell the server about every YAML and JSON file. The server decides for itself which of them are configuration documents: files named `*.dsc.yaml`, `*.dsc.yml`, `*.dsc.json` or `*.dsc.config.*`, and any other YAML or JSON file whose `$schema` is the schema of a DSC configuration document. For every other file it returns nothing: no suggestions, no problems and no errors. It works next to a general YAML or JSON language server and doesn't replace it
- **Settings**: the [settings](#settings) are the same, without the `dsc.` prefix and nested (`dsc.validation.enabled` becomes `{ "validation": { "enabled": false } }`). A client can pass them when it starts the server (`initializationOptions.settings`), answer the server's `workspace/configuration` request for the `dsc` section, or send them with `workspace/didChangeConfiguration` as `{ "dsc": { … } }`. What arrives later goes on top of what was passed at the start, setting by setting. A client that can't be asked is never asked
- **Snippets and Markdown**: suggestions are snippets and explanations are Markdown only for a client that says it supports them (`snippetSupport`, `documentationFormat`, `contentFormat`). Every other client gets plain text
- **Highlighting**: the parts of an expression are reported with the standard token types (`function`, `namespace`, `property`, `operator`, `parameter`, `variable`, `type`, `string`, `number`, `keyword`), so any editor that highlights through a language server colors them. Positions count UTF-16 code units
- **Quick fixes**: come with their edit for clients that take code actions that way, tied to the version of the document when the client supports that

A few things are optional, because the protocol has no way for a client to say it has them. A client that wants them names them in `initializationOptions`:

| Option | What it does |
| --- | --- |
| `settings` | The settings to start with, as described above |
| `retriggerCommand` | A command of the client that opens the suggestion list again. It is attached to suggestions that end where a value is expected. Without it nothing is attached |
| `refreshCommand` | A command of the client to offer for **Refresh DSC resources**, instead of the server's own `dsc.server.refresh` |
| `runCommands` | `true` when the client has the commands that run a document (`dsc.config.*`, `dsc.instance.*`). Only then does the server send code lenses, because the lenses point at those commands |
| `expressionTokenTypes` | `true` to get the server's own token types (`dscExpressionBracket`, `dscExpressionFunction` and three more) instead of the standard ones. The VS Code extension asks for them: it tells VS Code how to color them, which keeps the outer brackets of an expression apart from the punctuation inside |
| `logNotifications` | `true` to get log messages as `dsc/log` notifications with their exact level, instead of `window/logMessage` |

```json
{
  "initializationOptions": {
    "settings": {
      "path": "/usr/local/bin/dsc",
      "discovery": { "adaptedResources": false }
    }
  }
}
```

The server also sends a `dsc/status` notification when what it knows about the `dsc` installation changes, and carries out `dsc.server.refresh` and `dsc.server.clearCache` through `workspace/executeCommand`. A client can ignore all three.

To debug, press F5 for the extension, then run **Attach to Language Server** to step through the server. `src/data/builtinFunctions.json` is generated from a clone of [PowerShell/DSC](https://github.com/PowerShell/DSC) with `node scripts/generate-builtin-functions.js <path-to-clone>`.

## Questions, Issues, and Contributions

- If you come across a problem with the extension, please [file an issue](https://github.com/LibreDsc/dsc-vscode-completion/issues)
- Contributions are always welcome and all feedback is appreciated and welcome!
