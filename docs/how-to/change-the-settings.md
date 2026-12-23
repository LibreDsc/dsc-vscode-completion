# Change the settings

To point the extension or the language server at another `dsc`, or to turn a feature off, change a setting. The settings are the same everywhere; how you set them depends on the client.

For the list of settings, see [Settings][01].

## In VS Code

1. Run **DSC: Open Settings** from the Command Palette, or open **Settings** and search for `dsc`.
2. Change the setting. It takes effect at once.

To set it in `settings.json`, use the name with the prefix `dsc.`:

```json
{
  "dsc.path": "C:\\tools\\dsc",
  "dsc.discovery.adaptedResources": false
}
```

## In another editor or agent

Pass the settings when the client starts the server, as `settings` in the initialization options. The names lose the prefix `dsc.` and are nested:

```json
{
  "settings": {
    "path": "/usr/local/bin/dsc",
    "discovery": { "adaptedResources": false }
  }
}
```

Where this goes differs per client:

| Client             | Where                                                                                                            |
|--------------------|------------------------------------------------------------------------------------------------------------------|
| Neovim             | `init_options` of the server. See [Use the language server with Neovim][02]                                      |
| Helix              | `config` of the server, under `dsc`. See [Use the language server with Helix][03]                                |
| Zed                | `lsp.<server>.initialization_options`. See [Use the language server with Zed][04]                                |
| JetBrains editors  | **Initialization Options** of the server in LSP4IJ. See [Use the language server with a JetBrains editor][05]    |
| Claude Code        | `initializationOptions` in `.lsp.json`. See [Use the language server with Claude Code][06]                       |
| GitHub Copilot CLI | `initializationOptions` in the LSP configuration file. See [Use the language server with GitHub Copilot CLI][07] |

Restart the server after a change, unless your client sends changed settings by itself.

## Use a dsc that isn't in PATH

Set `path` to the `dsc` executable, or to the folder that contains it:

```json
{ "settings": { "path": "/opt/dsc" } }
```

## Stop asking adapters

Adapters such as the PowerShell adapter can take long to list their resources. To skip them, set `discovery.adaptedResources` to `false`. Adapted resources are then not suggested, and unknown resource types are not reported.

## Turn the problems off

When another tool already checks your documents, set `validation.enabled` to `false`. Suggestions, hover and highlighting stay.

## Turn the values on hover off

Set `hover.showValues` to `false`. The hover keeps the description and leaves the value out. See [Expression values][08].

<!-- Link reference definitions -->
[01]: ../reference/settings.md
[02]: use-with-neovim.md
[03]: use-with-helix.md
[04]: use-with-zed.md
[05]: use-with-jetbrains.md
[06]: use-with-claude-code.md
[07]: use-with-copilot-cli.md
[08]: ../explanation/expression-values.md
