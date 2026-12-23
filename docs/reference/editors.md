# Editors and agents

Reference for the editors and agents the language server has a guide for, and for which of those guides were tried on a real installation.

## Status

| Client             | Guide                                                 | Tried with                                    | Result                                                                         |
|--------------------|-------------------------------------------------------|-----------------------------------------------|--------------------------------------------------------------------------------|
| VS Code            | [Write your first document in VS Code][01]            | VS Code 1.151.1 on Windows 11, 2026-12-23     | Works. The extension is tested with every change                               |
| Claude Code        | [Use the language server with Claude Code][02]        | Claude Code 2.1.341 on Windows 11, 2026-12-23 | Works: problems after an edit, and hover with the value of an expression       |
| Neovim             | [Use the language server with Neovim][03]             | Not tried                                     | Written from the Neovim documentation                                          |
| Helix              | [Use the language server with Helix][04]              | Not tried                                     | Written from the Helix documentation                                           |
| Zed                | [Use the language server with Zed][05]                | Not tried                                     | Written from the Zed documentation. Needs an extension, which is not published |
| JetBrains editors  | [Use the language server with a JetBrains editor][06] | Not tried                                     | Written from the LSP4IJ documentation                                          |
| GitHub Copilot CLI | [Use the language server with GitHub Copilot CLI][07] | Not tried                                     | Written from the GitHub documentation                                          |

When you try a guide, update its row with the version, the platform and the date, and remove the note at the top of the guide.

## What each client uses

| Client             | Problems                        | Hover                                                      | Suggestions and quick fixes   | Runs next to a YAML or JSON server |
|--------------------|---------------------------------|------------------------------------------------------------|-------------------------------|------------------------------------|
| VS Code            | Yes                             | Yes                                                        | Yes                           | Yes                                |
| Claude Code        | Yes, after every edit           | Yes, through its LSP tool                                  | No. An agent doesn't use them | No. One server per file extension  |
| Neovim             | Yes                             | Yes                                                        | Yes                           | Yes                                |
| Helix              | Yes, merged from all servers    | Only from the first server in the list that supports hover | Yes, merged from all servers  | Yes                                |
| Zed                | Not checked                     | Not checked                                                | Not checked                   | Yes                                |
| JetBrains editors  | Not checked                     | Not checked                                                | Not checked                   | Not documented                     |
| GitHub Copilot CLI | Not in the list of what it uses | Yes                                                        | No                            | Not documented                     |

Only the rows for VS Code and Claude Code were observed. The other rows say what the documentation of the client describes; **Not checked** means the documentation was not read for it.

## What only VS Code has

The commands that run a document, the views that show the result, the code lenses and the status bar are part of the VS Code extension. Other clients get what the language server provides. See [Language server features][08].

## File endings

| Client             | How files are selected                                                      | What to configure                                        |
|--------------------|-----------------------------------------------------------------------------|----------------------------------------------------------|
| VS Code            | By a pattern on the file name                                               | Nothing. The extension selects `*.dsc.yaml` and the like |
| Claude Code        | By the last extension of the file name. `.dsc.yaml` as a key is not matched | `.yaml`, `.yml` and `.json`                              |
| Neovim             | By file type                                                                | `yaml` and `json`                                        |
| Helix              | By language                                                                 | `yaml` and `json`                                        |
| Zed                | By language                                                                 | `YAML` and `JSON`                                        |
| JetBrains editors  | By a file name pattern, language or file type                               | `*.yaml`, `*.yml` and `*.json`                           |
| GitHub Copilot CLI | By file extension                                                           | `.yaml`, `.yml` and `.json`                              |

A client that sends every YAML and JSON file is fine. The server answers for configuration documents only. See [Which files the language server answers for][09].

<!-- Link reference definitions -->
[01]: ../tutorials/write-your-first-document-in-vs-code.md
[02]: ../how-to/use-with-claude-code.md
[03]: ../how-to/use-with-neovim.md
[04]: ../how-to/use-with-helix.md
[05]: ../how-to/use-with-zed.md
[06]: ../how-to/use-with-jetbrains.md
[07]: ../how-to/use-with-copilot-cli.md
[08]: language-server-features.md
[09]: ../explanation/which-files-it-answers-for.md
