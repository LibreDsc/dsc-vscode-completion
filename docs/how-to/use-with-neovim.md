# Use the language server with Neovim

To get suggestions, problems and hover for configuration documents in Neovim, add the language server to the built-in LSP client. It runs next to the YAML and JSON servers you already use.

> [!NOTE]
> This guide was written from the [Neovim documentation][01] and has not been tried yet. If you try it, update [Editors and agents][02].

## Prerequisites

- The language server is installed and `dsc-language-server --version` works. See [Install the language server][03].
- Neovim 0.11 or later. For an older version, see [Neovim 0.10 and earlier](#neovim-010-and-earlier).

## Add the server

1. Add this to `init.lua`:

    ```lua
    vim.lsp.config('dsc', {
      cmd = { 'dsc-language-server', '--stdio' },
      filetypes = { 'yaml', 'json', 'jsonc' },
      root_markers = { '.git' },
    })
    vim.lsp.enable('dsc')
    ```

2. Restart Neovim and open a configuration document, for example `web.dsc.yaml`.

The server attaches to every YAML and JSON buffer and answers for configuration documents only. A server such as `yamlls` that is enabled for the same file types stays attached too.

## Check that it works

1. With a configuration document open, run:

    ```vim
    :checkhealth vim.lsp
    ```

2. Look for `dsc` under the active clients, with the buffer attached.

## Change the settings

Pass the settings in `init_options`, which the server reads when it starts:

```lua
vim.lsp.config('dsc', {
  cmd = { 'dsc-language-server', '--stdio' },
  filetypes = { 'yaml', 'json', 'jsonc' },
  root_markers = { '.git' },
  init_options = {
    settings = {
      path = '/usr/local/bin/dsc',
      discovery = { adaptedResources = false },
    },
  },
})
```

See [Settings][04] for every setting.

## Neovim 0.10 and earlier

Start the server from an autocommand:

```lua
vim.api.nvim_create_autocmd('FileType', {
  pattern = { 'yaml', 'json', 'jsonc' },
  callback = function(args)
    vim.lsp.start({
      name = 'dsc',
      cmd = { 'dsc-language-server', '--stdio' },
      root_dir = vim.fs.root(args.buf, { '.git' }),
    })
  end,
})
```

## Limitations

- **Problems that show up twice.** When `yamlls` checks the same document against its `$schema`, a mistake both servers catch is listed twice. See [The language server next to other language servers][05].
- **Windows.** npm installs the command as `dsc-language-server.cmd`. If Neovim doesn't find `dsc-language-server`, use `dsc-language-server.cmd` in `cmd`.

<!-- Link reference definitions -->
[01]: https://neovim.io/doc/user/lsp.html
[02]: ../reference/editors.md
[03]: install-the-language-server.md
[04]: ../reference/settings.md
[05]: ../explanation/next-to-other-language-servers.md
