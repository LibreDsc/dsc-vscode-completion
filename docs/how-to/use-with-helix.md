# Use the language server with Helix

To get suggestions and problems for configuration documents in Helix, define the language server in `languages.toml` and add it to the YAML and JSON languages, next to their default servers.

> [!NOTE]
> This guide was written from the [Helix documentation][01] and has not been tried yet. If you try it, update [Editors and agents][02].

## Prerequisites

- The language server is installed and `dsc-language-server --version` works. See [Install the language server][03].
- Helix 25.07 or later. The default servers named below are the ones of that release.

## Add the server

1. Open `languages.toml`. Create the file when it doesn't exist.

    | Platform        | File                                   |
    |-----------------|----------------------------------------|
    | Linux and macOS | `~/.config/helix/languages.toml`       |
    | Windows         | `%AppData%\helix\languages.toml`       |
    | One project     | `.helix/languages.toml` in the project |

2. Add the server and attach it to both languages:

    ```toml
    [language-server.dsc-language-server]
    command = "dsc-language-server"
    args = ["--stdio"]

    [[language]]
    name = "yaml"
    language-servers = ["yaml-language-server", "ansible-language-server", "dsc-language-server"]

    [[language]]
    name = "json"
    language-servers = ["vscode-json-language-server", "dsc-language-server"]
    ```

    The other names in `language-servers` are the defaults of Helix. Listing them keeps them.

3. Restart Helix and open a configuration document, for example `web.dsc.yaml`.

## Check that it works

Run this in a terminal:

```sh
hx --health yaml
```

The output lists the language servers that are configured for YAML and whether each command is found.

## Get the hover of this server

Helix merges suggestions, problems and quick fixes from every server in the list. For hover it asks only the first server in the list that supports it, which is `yaml-language-server` in the configuration above.

To get the hover of the DSC language server in YAML files, take hover away from `yaml-language-server`:

```toml
[[language]]
name = "yaml"
language-servers = [
  { name = "yaml-language-server", except-features = ["hover"] },
  "ansible-language-server",
  "dsc-language-server",
]
```

This changes hover in every YAML file, also in the ones that are not configuration documents.

## Change the settings

Helix sends the table `config` to the server when it starts, and again as its settings. Put the settings under `dsc`, so that both read the same:

```toml
[language-server.dsc-language-server]
command = "dsc-language-server"
args = ["--stdio"]
config = { dsc = { path = "/usr/local/bin/dsc", discovery = { adaptedResources = false } } }
```

See [Settings][04] for every setting.

## Limitations

- **Other YAML languages.** Helix treats Docker Compose files, GitHub Actions workflows and some others as languages of their own. The configuration above covers the language `yaml` only, which is where configuration documents belong.
- **Problems that show up twice.** A mistake that `yaml-language-server` also catches from the `$schema` is listed twice. See [The language server next to other language servers][05].

<!-- Link reference definitions -->
[01]: https://docs.helix-editor.com/languages.html
[02]: ../reference/editors.md
[03]: install-the-language-server.md
[04]: ../reference/settings.md
[05]: ../explanation/next-to-other-language-servers.md
