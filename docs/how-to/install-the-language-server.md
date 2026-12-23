# Install the language server

To use the language server outside VS Code, install the npm package `@libredsc/dsc-language-server`. It provides the command `dsc-language-server`, which an editor or an agent starts.

In VS Code you don't need this. The [extension][01] carries its own copy of the server.

## Prerequisites

- [Node.js][02] 22 or later.
- [Microsoft DSC][03], with `dsc` in `PATH`. To use a `dsc` that isn't in `PATH`, set `path`. See [Change the settings][04].

## Install

1. Install the package for your user:

    ```sh
    npm install -g @libredsc/dsc-language-server
    ```

2. Check that the command is found:

    ```sh
    dsc-language-server --version
    ```

    The command writes the version, for example `2026.8.0`.

If the command isn't found, the folder where npm puts global commands is not in `PATH`. `npm prefix -g` shows the folder: on Linux and macOS the commands are in its `bin` folder, on Windows in the folder itself.

## Update

```sh
npm install -g @libredsc/dsc-language-server@latest
```

A release of the language server has the same version as the release of the VS Code extension it was published with.

## Remove

```sh
npm uninstall -g @libredsc/dsc-language-server
```

The cache of resources stays behind. To remove it too, delete the file `vscode-completion-cache.json` from `%LocalAppData%\dsc` on Windows, or from `~/.dsc` on Linux and macOS.

## Next steps

Connect your editor or agent:

- [Use the language server with Neovim][05]
- [Use the language server with Helix][06]
- [Use the language server with Zed][07]
- [Use the language server with a JetBrains editor][08]
- [Use the language server with Claude Code][09]
- [Use the language server with GitHub Copilot CLI][10]

<!-- Link reference definitions -->
[01]: https://marketplace.visualstudio.com/items?itemName=LibreDsc.dsc-vscode-completion-provider
[02]: https://nodejs.org/
[03]: https://learn.microsoft.com/powershell/dsc/overview
[04]: change-the-settings.md
[05]: use-with-neovim.md
[06]: use-with-helix.md
[07]: use-with-zed.md
[08]: use-with-jetbrains.md
[09]: use-with-claude-code.md
[10]: use-with-copilot-cli.md
