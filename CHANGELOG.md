# Changelog

All notable changes to the DSC Configuration Completion extension will be documented in this file.

## [Unreleased]

### Added

- **Missing parameter values**: a run command asks for the value of every parameter that the document reads, that has no default and that the parameters file doesn't set, instead of failing with `Parameter '...' not found in context`. A parameter with `allowedValues` and a `bool` get a pick list, a `secureString` or `secureObject` a box that hides what is typed, and every answer is checked against the type and the limits of the parameter before `dsc` starts. What was entered is offered again on the next run of the document; secure values are never kept, and the log shows `***` in their place. **Get state** and **Insert current state** only ask for what the instance needs ([#27](https://github.com/LibreDsc/dsc-vscode-completion/issues/27))

- **Version requirements** for DSC using `directives.version` and for resources using `requireVersion` on an instance. If the requirement is not satisfied on this computer, a warning with the installed version will be shown rather than just failing the run (`Resource not found`, for example, for a resource). Version requirements are parsed like `dsc` does, so, for example, `3.4.0-preview.6` will not satisfy `>=3.0.0` and will show a warning. On hover of `requireVersion` or `directives.version`, you can see what version is installed on this computer and if it satisfies the requirement. This is a warning and not an error since a document can be created on one computer and executed on another ([#29](https://github.com/LibreDsc/dsc-vscode-completion/issues/29))

- **Conditions that are text**: a `condition` that is text and not an expression, like `condition: "true"`, is marked with a warning, on a resource instance and on an output. `dsc` only handles the item when the condition works out to `true`, and text never does, so it skips the item on every run without saying why. For the texts `true` and `false` a quick fix writes the expression that was meant, `"[true()]"` or `"[false()]"`. A condition that is a boolean (`condition: true`) gets that fix as well, instead of the quotes that would turn it into text ([#15](https://github.com/LibreDsc/dsc-vscode-completion/issues/15))

### Fixed

- **Multiple versions of a resource installed**: `dsc` shows all installed versions of a resource. The latest version is now the one being described and completed since that is the one `dsc` uses. Previously, it was the last one in the list.

### Security

- **Bundled packages**: the packages inside the extension and the language server are updated to versions that `npm audit` reports no advisories for, among them `@modelcontextprotocol/sdk` (1.32.3), `cross-spawn` (7.1.2) and `yaml` (2.9.1)

## [2026.9.0] - 2026-12-23

### Added

- **Language server on npm**: the language server is published as `@libredsc/dsc-language-server`. After `npm install -g @libredsc/dsc-language-server`, the command `dsc-language-server --stdio` starts it for any editor or AI agent that speaks the Language Server Protocol. It is released together with the extension and has the same version; the extension keeps its own copy, so nothing changes in VS Code
- **Documentation**: a `docs` folder with tutorials, how-to guides, reference and explanation for the extension and the language server, including guides for Neovim, Helix, Zed, JetBrains editors, Claude Code and GitHub Copilot CLI. The README is now an overview that links to it
- **Unused parameters and variables**: a parameter or variable that no expression reads is shown faded, with a note that it is never used and a quick fix that removes it. Calls inside a user-defined function don't count, because `parameters()` there reads the function's own parameters. Nothing is reported when the name that is read is itself worked out by an expression ([#9](https://github.com/LibreDsc/dsc-vscode-completion/issues/9))
- **Allowed values for a parameter default**: the `defaultValue` of a parameter that lists `allowedValues` is completed with those values, in the order they are listed, in YAML and JSON documents and for the parameters of a group ([#13](https://github.com/LibreDsc/dsc-vscode-completion/issues/13))

### Changed

- **Language server**: suggestions, checks, quick fixes, hover, signature help, document links, expression highlighting and code lenses now come from a language server that the extension starts as a separate process, instead of running inside VS Code. Nothing should look different. The run commands, the result views, the command menu and the status bar stay in the extension. This is the groundwork for using the same help in other editors ([#40](https://github.com/LibreDsc/dsc-vscode-completion/issues/40))
- **Language server without VS Code**: the language server can be started as a command (`node out/server.js --stdio`) by any editor or agent that speaks the Language Server Protocol, and no longer leans on what only VS Code does. It decides for itself which files are configuration documents (by their name, or by a `$schema` that is the schema of a DSC configuration document) and says nothing about other YAML and JSON files. It takes its settings when it is started as well as when it asks for them, sends snippets and Markdown only to clients that support them, and highlights expressions with the standard token types. Nothing changes in VS Code. See the [documentation](https://github.com/LibreDsc/dsc-vscode-completion/blob/main/docs/index.md) ([#41](https://github.com/LibreDsc/dsc-vscode-completion/issues/41))

## [2026.8.0] - 2026-12-11

### Added

- **Expression values on hover**: hovering a function in an expression shows what that call works out to, and hovering the name in `parameters('...')` or `variables('...')` shows the value of that parameter or variable. The value comes from `dsc config resolve` (3.4.0-preview.5 or later), which invokes no resource and changes nothing, and takes a parameters file next to the document into account. When a value can't be known before the document runs, the hover says why: functions such as `envvar()` and `reference()` need the computer the document runs on, and `copyIndex()` differs for every iteration. The value of a secure parameter, of anything that reads one, and of what a secure parameter or output is defined with is never shown. Turn it off with `dsc.hover.showValues` ([#26](https://github.com/LibreDsc/dsc-vscode-completion/issues/26))

## [2026.7.0] - 2026-12-11

### Added

- **Include file links and validation**: `configurationFile` and `parametersFile` in `Microsoft.DSC/Include` instances become clickable links (Ctrl+click / Cmd+click) when the target file exists relative to the document's folder. Missing files, relative paths that traverse above the document's folder with `..`, and unsupported UNC, device, or drive-relative paths are reported with warnings, while expression paths (`[...]`) are skipped
- **Security context**: a document or a resource instance that requires `securityContext: elevated` while VS Code isn't running as administrator (root on Linux and macOS), or `restricted` while it is, is marked on the `securityContext` line. The run commands, **Get state** and **Insert current state** say so before they start `dsc`, which would refuse the run, and explain how VS Code has to be started. The deprecated `metadata.Microsoft.DSC.securityContext` is checked the same way ([#28](https://github.com/LibreDsc/dsc-vscode-completion/issues/28))

## [2026.6.0] - 2026-12-10

### Added

- **Preview resolved document**: `DSC: Preview Resolved Document` shows what a configuration document turns into, next to the original: parameters bound, expressions evaluated, copy loops expanded and included documents embedded. Nothing is invoked or changed on the computer. The command runs `dsc config resolve` and is offered, in the Command Palette, as a CodeLens link and in the command menu, when the installed `dsc` has that command (3.4.0-preview.5 or later). A parameters file next to the document is passed along, and the preview follows the format of the document, YAML or JSON

### Changed

- The message shown when a run fails no longer starts with the timestamp and level of the `dsc` trace line

## [2026.5.0] - 2026-12-10

### Added

- **Properties of a `reference()`**: after `reference(resourceId(...)).` the properties of the referenced resource are completed from its schema, including read-only ones and the items of arrays. They are described on hover, and a property the resource doesn't define is reported with a quick fix
- **Missing `dependsOn`**: a `reference()` to an instance that is not a dependency, directly or through another dependency, is reported with a quick fix that adds it to `dependsOn`. It is a warning when the instance is declared further down, because the reference then fails, and a note when it is declared above
- **Argument types**: an argument of a kind the function doesn't accept is reported. This covers literals, parameters with a declared type, variables with a literal value, user-defined functions and functions that compute their result, with a quick fix that converts the argument with `string()` where text is expected

## [2026.4.0] - 2026-12-10

### Added

- **Expression syntax highlighting**: Semantic syntax highlighting inside DSC expressions (`[...]`) across YAML, JSON, and JSONC configuration documents, including multiline scalars, user-defined function namespaces, and `dsc.semanticHighlighting.enabled` ([#4](https://github.com/LibreDsc/dsc-vscode-completion/pull/4))
- **DSC server expression parsing**: Improved expression highlighting, diagnostics, and hover backed by the installed `dsc` server when supported (supporting `dsc server` on 3.3+ and `dsc mcp` on 3.2.x, kept connected for up to five minutes of idle time), controlled by `dsc.server.parseExpressions` with automatic fallback to the built-in parser when unavailable or timed out ([#4](https://github.com/LibreDsc/dsc-vscode-completion/pull/4))

## [2026.3.0] - 2026-12-04

### Fixed

- **Microsoft Store installs of `dsc`**: the App Execution Alias in `%LocalAppData%\Microsoft\WindowsApps` is recognised by checking the executable it points to. A broken or inaccessible link named `dsc.exe`, in `PATH` or in `dsc.path`, is skipped and no longer hides a working `dsc` further down ([#2](https://github.com/LibreDsc/dsc-vscode-completion/pull/2))
- `PATH` entries on Windows that are wrapped in quotes or padded with spaces are searched as well

## [2026.2.0] - 2026-12-04

### Added

- **Nested property completion**: properties of nested objects and of objects inside arrays are completed from the resource schema, including `oneOf` and `anyOf` branches
- **Document structure completion**: top-level sections, resource instance keys (`dependsOn`, `directives`, `condition`, `copy`, ...), parameter data types, a skeleton for an empty document and a snippet for a new resource instance
- **`dependsOn` completion**: a `resourceId()` entry for every other instance in the document
- **Expression support**: function completion and signature help inside `[...]`, with completion of the parameters, variables and resource instances the document defines. The function list comes from `dsc function list`, with a bundled list for versions that don't have the command
- **Validation**: unknown resource types and properties, missing required properties, values outside an enum, type mismatches, duplicate instances, deprecated resources, undefined parameters and variables, `resourceId()` calls that match no instance, unknown functions, wrong argument counts and expression syntax errors. Quick fixes are offered where the correction is clear
- **Hover** for properties, resource types, functions, parameters and variables
- **Run commands**: `DSC: Get Current State`, `DSC: Test Desired State`, `DSC: Preview Changes (What-If)`, `DSC: Apply Configuration` and `DSC: Export Configuration`, with the result shown side by side. Also available as CodeLens links and from the status bar
- **Insert current state**: replace the properties of a resource instance with its current state
- **JSON documents**: `.dsc.json` and `.dsc.config.json` files get the same features
- **Status bar item** with the dsc version, the number of resources and a command menu
- **`DSC: Refresh Resources`** command
- **Settings**: `dsc.path`, `dsc.discovery.adaptedResources`, `dsc.discovery.useMcp`, `dsc.validation.enabled`, `dsc.codeLens.enabled` and `dsc.run.traceLevel`

### Changed

- Resource discovery now starts from `dsc resource list`, so it sees exactly what dsc sees: `DSC_RESOURCE_PATH`, manifest lists (`*.dsc.manifests.*`), adapted resource manifests (`*.dsc.adaptedResource.json`) and manifest conditions are all honoured
- Adapters are handled generically. `Microsoft.Adapter/PowerShell` and `Microsoft.Adapter/WindowsPowerShell` are used when present; the adapters they replace (`Microsoft.DSC/PowerShell` and `Microsoft.Windows/WindowsPowerShell`) are only asked when the new ones are missing
- Schemas of adapted resources are fetched when you start working on an instance of one
- Groups, importers and adapters are offered as resource types, with adapters sorted last
- The configuration document schema of the installed dsc (`dsc schema --type configuration`) drives completion and validation of the document structure
- The extension no longer starts dsc for YAML files that are not configuration documents
- Value placeholders such as `<string>` only appear when suggestions are requested with Ctrl+Space
- The cache file has a new format. The file from the previous version is replaced on first use
- The source is split into modules; the language features in `src/language` are independent of the VS Code API and covered by unit tests, which now run in CI

### Fixed

- Resources were never rediscovered once the cache existed: activation and the manifest watcher both returned the cached list. The cache is now used for a fast start and refreshed in the background, and manifest changes trigger a real refresh
- Resource properties called `name` were hidden from completion
- Completing a value directly behind the colon (`type:`) produced invalid YAML
- A property named `type` inside `properties` was mistaken for the resource type of the instance
- Large `dsc resource list` output could exceed the process buffer and fail discovery

## [2026.1.0] - 2026-01-30

### Initial Release

#### Features

- **Resource Type Completion**: IntelliSense for DSC resource types with automatic snippet generation
  - Full property snippets with all available properties
  - Required-only property snippets for faster authoring
  - Smart detection of existing `name:` field to avoid duplicates
  - Tab stops for efficient navigation between properties
- **Property Completion**: Context-aware property suggestions with type information and descriptions
- **Value Completion**: Intelligent value suggestions for:
  - Enum properties with predefined allowed values
  - Boolean properties (true/false)
  - Type hints for strings, numbers, arrays, and objects
- **Resource Discovery**: Multiple discovery mechanisms
  - Model Context Protocol (MCP) integration for efficient resource discovery
  - Fallback to CLI-based discovery when MCP is unavailable
  - Persistent caching for fast activation
- **Schema Support**: Automatic fetching and caching of JSON schemas from DSC resources
- **Adapter Integration**: Support for adapter-provided resources
  - PowerShell DSC adapter
  - Windows PowerShell adapter
  - Generic adapter resource discovery
- **Smart YAML Support**: Proper indentation handling for both `type:` and `- type:` patterns

#### Commands

- **DSC: Clear Cache**: Command to clear the persistent cache and force rediscovery of resources

#### Performance

- Persistent cache stored at `%LocalAppData%\dsc\vscode-completion-cache.json` (Windows) or `~/.dsc/vscode-completion-cache.json` (Linux/macOS)
- Fast activation when cache is available (skips MCP connection on startup)
- Concurrent schema fetching with configurable limits
- File system watcher for automatic updates when resource manifests change
