# How the language server works

This page explains why the help for configuration documents comes from a language server, what the server finds out about your computer, and when it does so.

## Why a language server

Microsoft DSC has no language of its own. A configuration document is plain YAML or JSON, which keeps DSC independent of any tool, and makes a document harder to write: an editor that only knows YAML can't tell which resources exist, which properties they have or whether an expression is valid.

The answers to those questions don't depend on the editor. They depend on the `dsc` that is installed and on the resources it finds. So the code that works them out runs as a program of its own, the language server, and an editor talks to it over the [Language Server Protocol][01]. The VS Code extension is one client of that server. Neovim, Helix, a JetBrains editor or an AI agent can be another, and all of them get the same answers.

```text
VS Code extension ──┐
Neovim, Helix, ...  ├──  Language Server Protocol  ──  dsc-language-server  ──  dsc
AI agents ──────────┘
```

What is specific to an editor stays in the editor. The commands that run a document, the views that show the result and the status bar are part of the VS Code extension, not of the server.

## What the server finds out

The server asks `dsc` about itself and keeps the answers.

| What                                   | How                                                                                                                                                                                                                         |
|----------------------------------------|-----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| The resources on the computer          | `dsc resource list`, then one question to every adapter for the resources it provides                                                                                                                                       |
| The properties of a resource           | The JSON schema in the resource manifest when it is embedded. Otherwise the server asks `dsc`: through `dsc server` on DSC 3.3 or later, through `dsc mcp` on 3.2, and with `dsc resource schema` when neither is available |
| The functions of expressions           | `dsc function list`, with a list the server carries for versions of `dsc` that don't have the command                                                                                                                       |
| The schema of a configuration document | `dsc schema`, with a schema the server carries as a fallback                                                                                                                                                                |
| How an expression is built             | `dsc server` parses expressions when the installed `dsc` can. Otherwise the server's own parser does                                                                                                                        |
| The versions that are installed        | `dsc --version` for `dsc` itself, and the version of every resource in the lists above, to compare with the versions a document requires                                                                                    |
| How the server itself runs             | Whether it runs as administrator or root, to compare with the `securityContext` a document requires                                                                                                                         |

## When it does so

Nothing is started before it is needed.

1. The VS Code extension starts the server when the first configuration document is opened. Other clients start it when they start, or with the first YAML or JSON file.
2. The server starts `dsc` when the first configuration document is opened. A client that only opens other YAML and JSON files never causes `dsc` to run.
3. The first answers come from the cache, so suggestions work at once. In the background the server asks `dsc` again and updates what changed.
4. Adapters are slow to answer. They are asked again once a day, or when the client runs the refresh command.
5. The server watches the folders that hold resource manifests. When a manifest is added, changed or removed, it refreshes.

## The cache

The server stores what it found in one file, so that the next start is fast.

| Platform        | File                                              |
|-----------------|---------------------------------------------------|
| Windows         | `%LocalAppData%\dsc\vscode-completion-cache.json` |
| Linux and macOS | `~/.dsc/vscode-completion-cache.json`             |

The file holds the version of `dsc`, the resources with their schemas, the functions and the document schema. It holds nothing from your documents. The command `dsc.server.clearCache` (**DSC: Clear Cache** in VS Code) empties it.

## What the server never does

The server reads. It lists resources, reads schemas and parses expressions. To show the value of an expression on hover it runs `dsc config resolve`, which invokes no resource. It never gets, tests or sets the state of a resource; in VS Code that only happens when you run a command.

<!-- Link reference definitions -->
[01]: https://microsoft.github.io/language-server-protocol/
