# Check your first document outside VS Code

In this tutorial we will install the language server, connect it to Claude Code, and watch it report a mistake in a configuration document right after an edit. At the end we will know what the language server does on its own, without VS Code.

We use Claude Code because it shows what the server reports as plain text. The server works the same way in an editor such as Neovim or Helix; the how-to guides cover those.

We need:

- [Node.js][01] 22 or later.
- [Microsoft DSC][02] installed, with `dsc` in `PATH`. `dsc --version` in a terminal shows 3.4.0-preview.5 or later. With an older version everything works except step 6, which shows the value of an expression.
- Claude Code installed. This tutorial was run with Claude Code 2.1.341 on Windows 11.

## Step 1: install the language server

1. We install the package from npm:

    ```sh
    npm install -g @libredsc/dsc-language-server
    ```

2. We check the command:

    ```sh
    dsc-language-server --version
    ```

The command answers with a version, for example `2026.8.0`.

3. We start it without telling it how to talk:

    ```sh
    dsc-language-server
    ```

It says `No transport was given.` and lists the options. A language server doesn't talk to us, it talks to a client. The client we will use starts it with `--stdio`.

## Step 2: make a project with a document

1. We create a folder `dsc-tutorial` and, in it, the file `web.dsc.yaml`:

    ```yaml
    $schema: https://aka.ms/dsc/schemas/v3/bundled/config/document.json
    parameters:
      environment:
        type: string
        defaultValue: prod
    resources:
      - name: Greeting
        type: Microsoft.DSC.Debug/Echo
        properties:
          output: "[concat('web-', parameters('environment'))]"
      - name: Broken
        type: Microsoft.DSC.Debug/Echo
        properties:
          output: "[notAFunction('x')]"
    ```

    The second instance has a mistake on purpose: there is no function `notAFunction`.

2. In the same folder we create `compose.yaml`, a YAML file that is not a configuration document:

    ```yaml
    services:
      web:
        image: nginx
    ```

## Step 3: tell Claude Code about the server

Claude Code learns about a language server from a plugin.

1. Next to `dsc-tutorial`, we create a folder `dsc-lsp` with two files:

    ```text
    dsc-lsp/
    ├── .claude-plugin/
    │   └── plugin.json
    └── .lsp.json
    ```

2. In `.claude-plugin/plugin.json` we put:

    ```json
    {
      "name": "dsc-lsp",
      "version": "0.1.0",
      "description": "Language server for Microsoft DSC configuration documents"
    }
    ```

3. In `.lsp.json` we put:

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

We give the server every YAML and JSON file. It decides for itself which of them are configuration documents.

## Step 4: edit the document

1. In the folder `dsc-tutorial`, we start Claude Code with the plugin:

    ```sh
    claude --plugin-dir ../dsc-lsp
    ```

2. We ask:

    ```text
    In web.dsc.yaml, change the instance name 'Greeting' to 'Hello'. Fix nothing else.
    Then tell me which diagnostics were reported for the file.
    ```

Claude makes the edit. With the edit, Claude Code starts the language server and hands it the file. The server answers, and Claude reports what it received:

```text
web.dsc.yaml:
  ⚠ [Line 14:17] Unknown function 'notAFunction'. [unknownFunction] (dsc)
```

The server found the mistake in the instance we didn't touch. The part `(dsc)` is the source of the problem, and `unknownFunction` is its code.

## Step 5: edit a file that is not a configuration document

1. We ask:

    ```text
    In compose.yaml, change 'image: nginx' to 'image: nginx:latest'.
    Then tell me which diagnostics were reported for the file.
    ```

Claude reports no diagnostics. Claude Code handed this file to the server too, and the server stayed quiet: the name doesn't end with `.dsc.yaml`, and the file has no `$schema` of a configuration document.

## Step 6: ask for a value

1. We ask:

    ```text
    Use the LSP tool to hover over 'concat' in web.dsc.yaml and show me what it returns.
    ```

Claude shows the description of the function, and under it:

```text
Value: "web-prod"
```

The server asked `dsc` to work the expression out. No resource was run for it.

## What we did

We installed the language server as a command, connected a client to it, and saw the three things it does on its own: it reports problems after a change, it stays quiet in files that are not configuration documents, and it knows the value of an expression.

## Next steps

- [Use the language server with Claude Code][03] to keep the plugin for every session.
- [Use the language server with Neovim][04], [Helix][05], [Zed][06] or [a JetBrains editor][07].
- [What AI agents use][08] for what an agent does with a language server.

<!-- Link reference definitions -->
[01]: https://nodejs.org/
[02]: https://learn.microsoft.com/powershell/dsc/overview
[03]: ../how-to/use-with-claude-code.md
[04]: ../how-to/use-with-neovim.md
[05]: ../how-to/use-with-helix.md
[06]: ../how-to/use-with-zed.md
[07]: ../how-to/use-with-jetbrains.md
[08]: ../explanation/what-agents-use.md
