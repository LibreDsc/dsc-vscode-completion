# Use the language server with Claude Code

To let Claude Code see the problems in a configuration document right after it edits one, add the language server through a plugin. Claude Code then starts the server itself.

Tried with Claude Code 2.1.341 on Windows 11.

## Prerequisites

- The language server is installed and `dsc-language-server --version` works. See [Install the language server][01].
- Claude Code is installed.

## Create the plugin

A plugin is a folder. Claude Code reads the language servers of a plugin from a file named `.lsp.json`.

1. Create a folder for the plugin with this layout:

    ```text
    dsc-lsp/
    ├── .claude-plugin/
    │   └── plugin.json
    └── .lsp.json
    ```

2. Put this in `.claude-plugin/plugin.json`:

    ```json
    {
      "name": "dsc-lsp",
      "version": "0.1.0",
      "description": "Language server for Microsoft DSC configuration documents"
    }
    ```

3. Put this in `.lsp.json`:

    ```json
    {
      "dsc": {
        "command": "dsc-language-server",
        "args": ["--stdio"],
        "extensionToLanguage": {
          ".yaml": "yaml",
          ".yml": "yaml",
          ".json": "json"
        }
      }
    }
    ```

> [!IMPORTANT]
> Use `.yaml`, `.yml` and `.json` as the keys of `extensionToLanguage`. Claude Code matches a file on its last extension only, so a key such as `.dsc.yaml` matches nothing. The server receives every YAML and JSON file and answers for configuration documents only.

## Start Claude Code with the plugin

1. Start Claude Code in your project and name the folder of the plugin:

    ```sh
    claude --plugin-dir /path/to/dsc-lsp
    ```

2. Ask Claude to change a configuration document, for example `web.dsc.yaml`.

The server starts with the first edit of a YAML or JSON file. After the edit, Claude receives the problems the server found:

```text
web.dsc.yaml:
  ⚠ [Line 14:17] Unknown function 'notAFunction'. [unknownFunction] (dsc)
```

Claude can also ask the server for a hover, for example to see what an expression works out to.

`--plugin-dir` loads the plugin for one session. To have it in every session, add the plugin to a plugin marketplace and install it from there. See the [Claude Code documentation on plugins][02].

## Change the settings

Add `initializationOptions` to the server in `.lsp.json`:

```json
{
  "dsc": {
    "command": "dsc-language-server",
    "args": ["--stdio"],
    "extensionToLanguage": { ".yaml": "yaml", ".yml": "yaml", ".json": "json" },
    "initializationOptions": {
      "settings": {
        "path": "/usr/local/bin/dsc",
        "discovery": { "adaptedResources": false }
      }
    }
  }
}
```

See [Settings][03] for every setting.

> [!NOTE]
> Claude Code rejects a `.lsp.json` with a key it doesn't know, and the plugin then doesn't load. Check the spelling of every key.

## Check that it works

1. In a session, run `/plugin` and open the **Errors** tab. A plugin that didn't load, or a server that didn't start, is listed there.
2. Start Claude Code with `--debug` to see when the server starts and what it reports. The log has lines such as `Starting LSP server instance: plugin:dsc-lsp:dsc`.

## Limitations

- **One server per file extension.** When another plugin also claims `.yaml` or `.json`, the plugin that was registered first gets those files. See [The language server next to other language servers][04].
- **Files in Claude's own folders.** Claude Code doesn't hand files in its own working folders, such as its scratchpad, to a language server.
- **What Claude uses.** Problems after an edit, and hover. Suggestions, quick fixes and highlighting are not used by an agent. See [What AI agents use][05].

<!-- Link reference definitions -->
[01]: install-the-language-server.md
[02]: https://code.claude.com/docs/en/plugins-reference
[03]: ../reference/settings.md
[04]: ../explanation/next-to-other-language-servers.md
[05]: ../explanation/what-agents-use.md
