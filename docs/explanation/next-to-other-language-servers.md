# The language server next to other language servers

This page explains how the DSC language server shares a file with a general YAML or JSON language server, what you may see twice, and what happens in a client that allows only one server per file.

## Two servers, one file

A configuration document is a YAML or JSON file, and most editors already have a language server for those: `yaml-language-server` or `vscode-json-language-server`. That server knows the syntax, formats the file and, when the file has a `$schema`, checks it against that schema.

The DSC language server doesn't replace it. It knows nothing about formatting or YAML anchors. It adds what only DSC knows: the resources on the computer, their properties, the expressions and the rules between the parts of a document. The two are meant to run side by side.

## What the editor does with two answers

An editor that runs both servers has to combine their answers. Editors differ in how they do that.

| Editor  | Suggestions and problems                                 | Hover                                                                    |
|---------|----------------------------------------------------------|--------------------------------------------------------------------------|
| VS Code | Merged from all sources                                  | All hovers are shown                                                     |
| Neovim  | Every attached server is asked                           | Every attached server is asked                                           |
| Helix   | Merged from all servers                                  | Only the first server in `language-servers` that supports hover is asked |
| Zed     | A server from an extension runs next to the built-in one | Not checked                                                              |

The Neovim, Helix and Zed rows come from the documentation of those editors and were not tried. See [Editors and agents][01].

## Problems that show up twice

The general server checks a document against its `$schema`. The schema of a configuration document says that `resources` is required and that `type` is a string, and the DSC language server checks the same. A mistake that both catch is reported twice, once by each server.

Each problem names its source. The ones of this server have the source `dsc`. When the duplicates get in the way, turn one side off:

- Turn the problems of this server off with the setting `validation.enabled`. Suggestions, hover and highlighting stay.
- Or turn schema validation off in the general server, with its own settings.

## Clients with one server per file

Some clients give a file to one language server only. Claude Code does: every file extension belongs to one server, and when two servers claim `.yaml`, the first one that was registered gets the files.

In such a client the DSC language server has to be the one for `.yaml`, `.yml` and `.json`. That works because the server stays quiet in files that are not configuration documents. See [Which files the language server answers for][02]. The price is that no other server can serve those files in that client.

<!-- Link reference definitions -->
[01]: ../reference/editors.md
[02]: which-files-it-answers-for.md
