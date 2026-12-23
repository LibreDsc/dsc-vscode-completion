# What AI agents use

This page explains what an AI coding agent gets from the language server, and what it doesn't use.

## An agent is not an editor

A person in an editor sees suggestions while typing, colors in the text and a lightbulb with quick fixes. An agent sees none of that. It writes a whole edit at once and then needs to know whether the result is right.

So an agent uses a small part of a language server:

| What the server offers                | A person in an editor | An agent                                  |
|---------------------------------------|-----------------------|-------------------------------------------|
| Problems after a change               | Yes                   | Yes. This is the main use                 |
| Hover                                 | Yes                   | Yes, when the agent asks for it           |
| Suggestions and snippets              | Yes                   | No                                        |
| Quick fixes                           | Yes                   | No. The agent writes the fix itself       |
| Highlighting                          | Yes                   | No                                        |
| Go to definition, references, symbols | Yes                   | Yes. This server doesn't provide them yet |

## Problems after an edit

The value for an agent is the feedback right after it changed a document. Without a language server, an agent that invents a resource type or a function name only finds out when `dsc` runs the document. With it, the edit comes back with the problem attached:

```text
web.dsc.yaml:
  ⚠ [Line 14:17] Unknown function 'notAFunction'. [unknownFunction] (dsc)
```

The agent reads the message and corrects the document in the same turn. The messages are written to be read without the editor around them: they name the function, property or resource and say what is wrong with it.

## Hover

An agent that can ask for a hover gets the same text a person does: the description of a property or a function and, in an expression, the value it works out to. That lets an agent check what `[concat('web-', parameters('environment'))]` becomes without running the document.

## What differs per agent

Agents choose what they use from a server.

- **Claude Code** receives the problems after every edit and has a tool for hover and navigation.
- **GitHub Copilot CLI** documents navigation and hover as what it uses. Problems are not in that list.

See [Editors and agents][01] for what was tried.

## Navigation

Agents use go to definition, find references and the list of symbols in a document to find their way. This server doesn't answer those requests yet. They are planned as part of the work on [going to a definition][02] and [the outline of a document][03].

<!-- Link reference definitions -->
[01]: ../reference/editors.md
[02]: https://github.com/LibreDsc/dsc-vscode-completion/issues/17
[03]: https://github.com/LibreDsc/dsc-vscode-completion/issues/19
