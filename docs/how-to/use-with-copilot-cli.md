# Use the language server with GitHub Copilot CLI

To give GitHub Copilot CLI the language server for configuration documents, add it to the list of language servers of Copilot CLI, for yourself or for a repository.

> [!NOTE]
> This guide was written from the [GitHub documentation][01] and has not been tried yet. If you try it, update [Editors and agents][02].

## Prerequisites

- The language server is installed and `dsc-language-server --version` works. See [Install the language server][03].
- GitHub Copilot CLI is installed.

## Add the server

1. Choose where the configuration goes:

    | For                                | File                                  |
    |------------------------------------|---------------------------------------|
    | You, in every repository           | `~/.copilot/lsp-config.json`          |
    | Everyone who works in a repository | `.github/lsp.json` in that repository |

2. Add the server to the file:

    ```json
    {
      "lspServers": {
        "dsc": {
          "command": "dsc-language-server",
          "args": ["--stdio"],
          "fileExtensions": {
            ".yaml": "yaml",
            ".yml": "yaml",
            ".json": "json"
          }
        }
      }
    }
    ```

3. In Copilot CLI, load the configuration again:

    ```text
    /lsp reload
    ```

## Check that it works

1. List the servers:

    ```text
    /lsp list
    ```

2. Test that the server starts:

    ```text
    /lsp test dsc
    ```

3. When the test fails, read the log:

    ```text
    /lsp logs
    ```

## Change the settings

Add `initializationOptions` to the server:

```json
{
  "lspServers": {
    "dsc": {
      "command": "dsc-language-server",
      "args": ["--stdio"],
      "fileExtensions": { ".yaml": "yaml", ".yml": "yaml", ".json": "json" },
      "initializationOptions": {
        "settings": {
          "path": "/usr/local/bin/dsc"
        }
      }
    }
  }
}
```

See [Settings][04] for every setting.

## Limitations

- **What Copilot CLI uses.** The GitHub documentation lists navigation and hover as what Copilot CLI uses a language server for. Of those, this server provides hover. Problems are not in that list, so don't count on Copilot CLI seeing them. See [What AI agents use][05].
- **File extensions.** Every example in the GitHub documentation uses a single extension. Whether a key such as `.dsc.yaml` is matched is not documented, so use `.yaml`, `.yml` and `.json`.

<!-- Link reference definitions -->
[01]: https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/add-lsp-servers
[02]: ../reference/editors.md
[03]: install-the-language-server.md
[04]: ../reference/settings.md
[05]: ../explanation/what-agents-use.md
