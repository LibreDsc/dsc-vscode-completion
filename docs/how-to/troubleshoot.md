# Troubleshoot

To find out why suggestions, problems or a run command don't behave as expected, start with the log, then look up the symptom below.

## Read the log

### In VS Code

1. Run **DSC: Show Log** from the Command Palette. The **Microsoft DSC** output channel opens.
2. Read the messages around the time of the problem. The log shows:

    - The progress of resource discovery and the connection to the server built into `dsc`.
    - What was read from and written to the cache.
    - The command line and the trace messages of every document you ran.
    - Errors of the extension and of the language server.

To see more detail, set the log level of the channel with the gear button of the **Output** panel.

### In another editor or agent

The language server sends its log to the client as `window/logMessage` notifications. Where they appear depends on the client: the LSP log in Neovim, the LSP console in a JetBrains editor, `/lsp logs` in GitHub Copilot CLI, or the debug log of Claude Code (`claude --debug`).

## Nothing happens in a document

| Check         | Fix                                                                                                                                                                              |
|---------------|----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| The file name | In VS Code the name must end with `.dsc.yaml`, `.dsc.yml`, `.dsc.json` or `.dsc.config.` followed by `yaml`, `yml` or `json`                                                     |
| The `$schema` | Outside VS Code, a file with another name is recognized by a `$schema` that is the schema of a DSC configuration document. See [Which files the language server answers for][01] |
| The server    | Outside VS Code, check that `dsc-language-server --version` works in the terminal the client is started from                                                                     |

## dsc is not found

The status bar in VS Code shows **DSC not found**, and no resource types are suggested.

1. Run `dsc --version` in a terminal. When that fails, [install Microsoft DSC][02].
2. When `dsc` is installed outside `PATH`, set `path` to the executable or its folder. See [Change the settings][03].

## No resources, or a resource is missing

1. Run **DSC: Refresh Resources** in VS Code, or the command `dsc.server.refresh` from another client. Resources from adapters are listed once a day, so a PowerShell module you just installed shows up after a refresh.
2. When that doesn't help, run **DSC: Clear Cache**, or `dsc.server.clearCache`, to discover everything from the start.
3. Check that `discovery.adaptedResources` is not `false`. When it is, adapters are not asked.

## A resource type is reported as not found

The resource is not among the ones `dsc` listed. Run `dsc resource list` in a terminal to see what `dsc` finds, then refresh as described above. The quick fix **Refresh DSC resources** on the problem does the same.

## Problems are reported twice

Another language server or extension checks the same document against its `$schema`. Turn one of the two off: set `validation.enabled` to `false` to stop the problems of this server, or turn schema validation off in the other tool. See [The language server next to other language servers][04].

## Expressions look like plain strings

1. Check that `semanticHighlighting.enabled` is not `false`.
2. In VS Code, check that `editor.semanticHighlighting.enabled` is not `false`.
3. Try another theme. The colors come from the theme, and some themes give several kinds of token the same color.

## A hover shows no value

1. Check the version of `dsc`. Values need 3.4.0-preview.5 or later.
2. Check that `hover.showValues` is not `false`.
3. Read the hover. When a value can't be known before the document runs, the hover says why. See [Expression values][05].

## A run command refuses to start

The document or an instance requires a security context that VS Code doesn't run in. Start VS Code as administrator, or without administrator rights, as the message says. See [Run a document from VS Code][06].

## Report a problem

When none of this helps, [file an issue][07] with the version of the extension or of the language server, the version of `dsc` and the part of the log that shows the problem.

<!-- Link reference definitions -->
[01]: ../explanation/which-files-it-answers-for.md
[02]: https://learn.microsoft.com/powershell/dsc/overview
[03]: change-the-settings.md
[04]: ../explanation/next-to-other-language-servers.md
[05]: ../explanation/expression-values.md
[06]: run-a-document-from-vs-code.md
[07]: https://github.com/LibreDsc/dsc-vscode-completion/issues
