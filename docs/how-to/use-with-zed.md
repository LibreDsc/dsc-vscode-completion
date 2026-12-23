# Use the language server with Zed

Zed starts a language server only when Zed itself or an extension provides it. There is no setting that adds a server by its command. To use the language server in Zed today, you build a small extension of your own and install it as a dev extension.

> [!NOTE]
> This guide was written from the [Zed documentation][01] and has not been tried yet. The Rust code below was not compiled. If you try it, update [Editors and agents][02].

## Prerequisites

- The language server is installed and `dsc-language-server --version` works. See [Install the language server][03].
- Zed, and Rust installed with [rustup][04]. Zed compiles a dev extension to WebAssembly when you install it.

## Create the extension

1. Create a folder with this layout:

    ```text
    dsc-language-server-zed/
    ├── extension.toml
    ├── Cargo.toml
    └── src/
        └── lib.rs
    ```

2. Put this in `extension.toml`:

    ```toml
    id = "dsc-language-server"
    name = "DSC Language Server"
    version = "0.0.1"
    schema_version = 1
    authors = ["Your Name <you@example.com>"]
    description = "Language server for Microsoft DSC configuration documents"

    [language_servers.dsc-language-server]
    name = "DSC Language Server"
    languages = ["YAML", "JSON", "JSONC"]
    ```

3. Put this in `Cargo.toml`:

    ```toml
    [package]
    name = "dsc-language-server-zed"
    version = "0.0.1"
    edition = "2021"

    [lib]
    crate-type = ["cdylib"]

    [dependencies]
    zed_extension_api = "0.7.0"
    ```

4. Put this in `src/lib.rs`. It tells Zed to start the command that npm installed:

    ```rust
    use zed_extension_api as zed;

    struct DscExtension;

    impl zed::Extension for DscExtension {
        fn new() -> Self {
            Self
        }

        fn language_server_command(
            &mut self,
            _id: &zed::LanguageServerId,
            worktree: &zed::Worktree,
        ) -> zed::Result<zed::Command> {
            let path = worktree
                .which("dsc-language-server")
                .ok_or_else(|| "dsc-language-server was not found in PATH".to_string())?;
            Ok(zed::Command {
                command: path,
                args: vec!["--stdio".into()],
                env: Default::default(),
            })
        }
    }

    zed::register_extension!(DscExtension);
    ```

## Install the extension

1. In Zed, open the **Extensions** page.
2. Select **Install Dev Extension** and choose the folder of the extension.
3. Open a configuration document, for example `web.dsc.yaml`.

The server of the extension runs next to the YAML and JSON servers that are built into Zed, as long as the `language_servers` setting of the language still contains `"..."`, which is the default.

## Change the settings

Add the settings to the Zed settings file, under the ID of the server:

```json
{
  "lsp": {
    "dsc-language-server": {
      "initialization_options": {
        "settings": {
          "path": "/usr/local/bin/dsc"
        }
      }
    }
  }
}
```

See [Settings][05] for every setting.

## Limitations

- **No published extension.** Nobody has published an extension for this server to the Zed extension registry. Until then, the dev extension above is the only way.
- **Problems that show up twice.** A mistake that the built-in YAML server also catches from the `$schema` is listed twice. See [The language server next to other language servers][06].

<!-- Link reference definitions -->
[01]: https://zed.dev/docs/extensions/languages
[02]: ../reference/editors.md
[03]: install-the-language-server.md
[04]: https://rustup.rs/
[05]: ../reference/settings.md
[06]: ../explanation/next-to-other-language-servers.md
