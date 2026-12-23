# Use the language server with a JetBrains editor

To get suggestions, problems and hover for configuration documents in IntelliJ IDEA, Rider, PyCharm or another JetBrains editor, add the language server through the LSP4IJ plugin. LSP4IJ lets you define a language server in the settings, without a separate plugin for DSC.

> [!NOTE]
> This guide was written from the [LSP4IJ documentation][01] and has not been tried yet. If you try it, update [Editors and agents][02].

## Prerequisites

- The language server is installed and `dsc-language-server --version` works. See [Install the language server][03].
- A JetBrains editor with the [LSP4IJ][04] plugin installed from the JetBrains Marketplace.

## Add the server

1. Open **Settings** > **Languages & Frameworks** > **Language Servers**.
2. Select **+** to open the **New Language Server** dialog.
3. On the **Server** tab, enter:

    | Field       | Value                         |
    |-------------|-------------------------------|
    | **Name**    | `DSC`                         |
    | **Command** | `dsc-language-server --stdio` |

    On Windows, use `dsc-language-server.cmd --stdio`. LSP4IJ starts the command directly, without a shell.

4. On the **Mappings** tab, open **File name patterns** and add:

    | File name pattern | Language ID |
    |-------------------|-------------|
    | `*.yaml`          | `yaml`      |
    | `*.yml`           | `yaml`      |
    | `*.json`          | `json`      |

5. Select **OK**.
6. Open a configuration document, for example `web.dsc.yaml`. The server starts with the first file that matches.

## Check that it works

Open the LSP console of LSP4IJ, the **Language Servers** tool window. The server `DSC` is listed with its state, and the console shows the messages between the editor and the server.

## Change the settings

1. Open the server in **Settings** > **Languages & Frameworks** > **Language Servers**.
2. On the **Configuration** tab, put the settings in **Initialization Options**:

    ```json
    {
      "settings": {
        "path": "/usr/local/bin/dsc",
        "discovery": { "adaptedResources": false }
      }
    }
    ```

3. Restart the server from the LSP console.

LSP4IJ also has a field **Configuration**, which it sends as the settings of the server. There the same settings go under `dsc`:

```json
{
  "dsc": {
    "path": "/usr/local/bin/dsc"
  }
}
```

See [Settings][05] for every setting.

## Limitations

- **Next to the built-in YAML and JSON support.** The LSP4IJ documentation doesn't say how its servers combine with what the editor does for YAML and JSON itself. Expect a mistake that both catch to be listed twice.
- **A plugin of its own.** JetBrains also has an LSP interface for plugin authors. A plugin that uses it would need no manual setup. There is none for this server.

<!-- Link reference definitions -->
[01]: https://github.com/redhat-developer/lsp4ij/blob/main/docs/UserDefinedLanguageServer.md
[02]: ../reference/editors.md
[03]: install-the-language-server.md
[04]: https://github.com/redhat-developer/lsp4ij
[05]: ../reference/settings.md
