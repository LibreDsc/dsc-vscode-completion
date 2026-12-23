# DSC language server

A language server for [Microsoft Desired State Configuration (DSC)](https://learn.microsoft.com/powershell/dsc/overview) configuration documents. It gives any editor or AI agent that speaks the [Language Server Protocol](https://microsoft.github.io/language-server-protocol/) what the VS Code extension [Desired State Configuration Completion](https://marketplace.visualstudio.com/items?itemName=LibreDsc.dsc-vscode-completion-provider) has:

- **Suggestions** for resource types, properties, values and expressions, from the resources on your computer.
- **Problems** while you write: unknown resources and properties, missing required properties, invalid expressions, missing included files.
- **Hover** with descriptions and, in an expression, the value it works out to.
- **Highlighting** of the parts of an expression, and **quick fixes** where the correction is clear.

## Install

The server needs [Node.js](https://nodejs.org/) 22 or later and `dsc` in `PATH`.

```sh
npm install -g @libredsc/dsc-language-server
dsc-language-server --version
```

## Use

An editor or agent starts the server as a command:

```sh
dsc-language-server --stdio
```

Give it every YAML and JSON file. It answers for configuration documents only: files named `*.dsc.yaml`, `*.dsc.json` or `*.dsc.config.*`, and files whose `$schema` is the schema of a DSC configuration document. It runs next to a general YAML or JSON language server and doesn't replace it.

| Client             | Guide                                                                                                                                              |
|--------------------|----------------------------------------------------------------------------------------------------------------------------------------------------|
| Neovim             | [Use the language server with Neovim](https://github.com/LibreDsc/dsc-vscode-completion/blob/main/docs/how-to/use-with-neovim.md)                  |
| Helix              | [Use the language server with Helix](https://github.com/LibreDsc/dsc-vscode-completion/blob/main/docs/how-to/use-with-helix.md)                    |
| Zed                | [Use the language server with Zed](https://github.com/LibreDsc/dsc-vscode-completion/blob/main/docs/how-to/use-with-zed.md)                        |
| JetBrains editors  | [Use the language server with a JetBrains editor](https://github.com/LibreDsc/dsc-vscode-completion/blob/main/docs/how-to/use-with-jetbrains.md)   |
| Claude Code        | [Use the language server with Claude Code](https://github.com/LibreDsc/dsc-vscode-completion/blob/main/docs/how-to/use-with-claude-code.md)        |
| GitHub Copilot CLI | [Use the language server with GitHub Copilot CLI](https://github.com/LibreDsc/dsc-vscode-completion/blob/main/docs/how-to/use-with-copilot-cli.md) |

Which of these guides were tried, and with which version, is listed in [Editors and agents](https://github.com/LibreDsc/dsc-vscode-completion/blob/main/docs/reference/editors.md).

## Settings

Pass settings when the client starts the server, as `settings` in the initialization options:

```json
{
  "settings": {
    "path": "/usr/local/bin/dsc",
    "discovery": { "adaptedResources": false }
  }
}
```

See [Settings](https://github.com/LibreDsc/dsc-vscode-completion/blob/main/docs/reference/settings.md) and [Initialization options](https://github.com/LibreDsc/dsc-vscode-completion/blob/main/docs/reference/initialization-options.md).

## Documentation

The [documentation](https://github.com/LibreDsc/dsc-vscode-completion/blob/main/docs/index.md) has tutorials, how-to guides, the reference and background.

## Version

A release of this package has the same version as the release of the VS Code extension it was published with. The extension carries its own copy of the server; VS Code users don't need this package.

## License

MIT
