# Language server features

Reference for what the language server answers, and how the answer depends on what the client says it can do. For what these features look like in VS Code, see [Features in VS Code][01].

## Documents

The server keeps the text of the documents that the client opens, and takes changes incrementally. Positions count UTF-16 code units; the server states `utf-16` as its position encoding.

It only answers for configuration documents. For every other document it returns nothing. See [Which files the language server answers for][02].

## Requests

| Request                            | What the server returns                                                                                                                                                                                                                    |
|------------------------------------|--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| `textDocument/completion`          | Resource types, properties at any depth, allowed values, the sections of a document, and inside an expression the functions, parameters, variables and resource instances. Trigger characters: `:`, space, `[`, `(`, `'`, `"`, `,` and `.` |
| `textDocument/hover`               | The description of the property, resource type, function, parameter or variable under the cursor. In an expression also its value, when `dsc` can work it out. On a version requirement, what the computer has                             |
| `textDocument/signatureHelp`       | The signature of the function whose arguments the cursor is in, with the current parameter. Trigger characters: `(` and `,`                                                                                                                |
| `textDocument/codeAction`          | Quick fixes for the problems the server reported                                                                                                                                                                                           |
| `textDocument/documentLink`        | Links for the files named in `Microsoft.DSC/Include` instances, when the file exists                                                                                                                                                       |
| `textDocument/semanticTokens/full` | The parts of every expression. See [Token types][03]                                                                                                                                                                                       |
| `textDocument/codeLens`            | The run commands. Only announced for a client that sets `runCommands` in the [initialization options][04]                                                                                                                                  |
| `workspace/executeCommand`         | `dsc.server.refresh` and `dsc.server.clearCache`. See [Notifications and commands][05]                                                                                                                                                     |

## Problems

The server sends problems with `textDocument/publishDiagnostics` after a document is opened or changed. Every problem has the source `dsc` and a code, for example `unknownResource` or `missingProperty`.

| Kind of problem    | Examples                                                                                                                                                                          |
|--------------------|-----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| Resources          | A resource type that `dsc` doesn't have, a deprecated resource, two instances with the same name                                                                                  |
| Properties         | A property the resource doesn't define, a required property that is missing, a value of the wrong type or outside the allowed values                                              |
| Expressions        | A function that doesn't exist, the wrong number or kind of arguments, a parameter or variable that isn't defined, a `reference()` to an instance that is missing from `dependsOn` |
| Conditions         | A `condition` of an instance or an output that is text and not an expression, which makes `dsc` skip the item on every run                                                        |
| Included files     | A file that doesn't exist, a path above the folder of the document                                                                                                                |
| Security context   | A document or instance that requires to run elevated, or not elevated, while the server runs the other way                                                                        |
| Required versions  | A `directives.version` that the installed `dsc` doesn't meet, a `requireVersion` that no installed version of the resource meets                                                  |
| Unused definitions | A parameter or variable that no expression reads. Sent with the tag `Unnecessary`                                                                                                 |

A resource type is only reported as unknown after `dsc` has listed its resources and every adapter has answered once.

A problem about an included file goes away, or comes back, when the file appears or disappears. The server watches the folders of included files itself.

## What depends on the client

The server reads the client capabilities from the `initialize` request. A client that announces nothing gets the plainest form of every answer.

| Client capability                                                                         | With it                                                                                                                   | Without it                                                                                     |
|-------------------------------------------------------------------------------------------|---------------------------------------------------------------------------------------------------------------------------|------------------------------------------------------------------------------------------------|
| `textDocument.completion.completionItem.snippetSupport`                                   | Suggestions are snippets with tab stops and placeholders                                                                  | Plain text. A placeholder becomes its default text, a choice becomes its first option          |
| `textDocument.completion.completionItem.insertTextModeSupport`                            | The server says how the lines of a suggestion are indented. See [Indentation of suggestions](#indentation-of-suggestions) | The server goes by `textDocument.completion.insertTextMode`, or else by the kind of suggestion |
| `textDocument.completion.completionItem.documentationFormat` contains `markdown`          | The description of a suggestion is Markdown                                                                               | Plain text                                                                                     |
| `textDocument.completion.completionItem.tagSupport`                                       | A deprecated suggestion has the tag `Deprecated`                                                                          | It has `deprecated: true`                                                                      |
| `textDocument.hover.contentFormat` contains `markdown`                                    | A hover is Markdown                                                                                                       | Plain text                                                                                     |
| `textDocument.signatureHelp.signatureInformation.documentationFormat` contains `markdown` | The description of a signature is Markdown                                                                                | Plain text                                                                                     |
| `textDocument.signatureHelp.signatureInformation.parameterInformation.labelOffsetSupport` | A parameter is given as a range in the signature                                                                          | It is given as text                                                                            |
| `textDocument.codeAction.codeActionLiteralSupport`                                        | A quick fix carries its edit                                                                                              | Only the command **Refresh DSC resources** is offered                                          |
| `workspace.workspaceEdit.documentChanges`                                                 | The edit of a quick fix names the version of the document                                                                 | The edit has no version                                                                        |
| `workspace.configuration`                                                                 | The server asks for the `dsc` settings                                                                                    | The server is never the one to ask. See [Settings][06]                                         |
| `workspace.didChangeWatchedFiles.dynamicRegistration`                                     | The server asks the client to watch YAML and JSON files, for included files in the workspace                              | The server relies on its own watch                                                             |
| `workspace.semanticTokens.refreshSupport`                                                 | The server asks for a redraw when the resources or functions changed                                                      | The highlighting updates with the next request of the client                                   |

A quick fix is only offered for the version of the document the problem was found in. After an edit, the fix returns once the document was checked again.

## Indentation of suggestions

Some suggestions have several lines, such as `dependsOn:` with its first entry. The lines after the first have to be indented as far as the line the suggestion is inserted on. Who adds that indentation depends on the client.

| Client                                                                  | What the server sends                                                                                                               |
|-------------------------------------------------------------------------|-------------------------------------------------------------------------------------------------------------------------------------|
| `insertTextModeSupport` contains `adjustIndentation`                    | The text without the indentation, and `insertTextMode` set to `adjustIndentation`. The client adds it. VS Code works this way       |
| `insertTextModeSupport` contains only `asIs`                            | The text with the indentation in it, and `insertTextMode` set to `asIs`                                                             |
| No `insertTextModeSupport`, and `insertTextMode` is `adjustIndentation` | The text without the indentation                                                                                                    |
| No `insertTextModeSupport`, and `insertTextMode` is `asIs`              | The text with the indentation in it                                                                                                 |
| Neither                                                                 | A snippet without the indentation, because clients usually add it when they expand a snippet. Plain text with the indentation in it |

## What the server does not do

The server doesn't run documents. The commands that get, test, apply, export or resolve a document belong to the VS Code extension. See [Commands in VS Code][07].

<!-- Link reference definitions -->
[01]: vs-code-features.md
[02]: ../explanation/which-files-it-answers-for.md
[03]: initialization-options.md#token-types
[04]: initialization-options.md
[05]: notifications-and-commands.md
[06]: settings.md
[07]: vs-code-commands.md
