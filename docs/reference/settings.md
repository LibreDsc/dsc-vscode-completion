# Settings

Reference for the settings of the VS Code extension and the language server. Both use the same settings. To change one, see [Change the settings][01].

## Names

In VS Code a setting has the prefix `dsc.`, for example `dsc.validation.enabled`.

Every other client passes the settings to the language server as one nested object without the prefix. `dsc.validation.enabled` becomes:

```json
{ "validation": { "enabled": false } }
```

## Settings

| Setting                        | Type    | Default | Description                                                                                                                                                     |
|--------------------------------|---------|---------|-----------------------------------------------------------------------------------------------------------------------------------------------------------------|
| `path`                         | string  | empty   | Path to the `dsc` executable, or to the folder that contains it. When empty, `dsc` is looked up in `PATH`                                                       |
| `discovery.adaptedResources`   | boolean | `true`  | Ask adapters for the resources they provide. When `false`, adapted resources are not suggested and unknown resource types are not reported                      |
| `discovery.useMcp`             | boolean | `true`  | Use the server built into `dsc` to read resource schemas in bulk                                                                                                |
| `validation.enabled`           | boolean | `true`  | Report problems in configuration documents                                                                                                                      |
| `semanticHighlighting.enabled` | boolean | `true`  | Highlight the parts of an expression (`[...]`). The colors come from the theme of the editor                                                                    |
| `server.parseExpressions`      | boolean | `true`  | Ask the installed `dsc` to parse expressions for highlighting, problems and hover. When `false`, or when `dsc` can't do it, the built-in parser is used         |
| `hover.showValues`             | boolean | `true`  | Show the value of a function, parameter or variable on hover. Needs `dsc` 3.4.0-preview.5 or later                                                              |
| `codeLens.enabled`             | boolean | `true`  | Show the run commands above a document and its resource instances. Only has an effect in a client that has the run commands, which today is VS Code             |
| `run.traceLevel`               | string  | `warn`  | Trace level that the VS Code extension passes to `dsc` when it runs a document: `error`, `warn`, `info`, `debug` or `trace`. The language server doesn't use it |

A value of the wrong type is ignored and the default is used.

## How the language server receives settings

| Way                                 | When                                                                                                                                                  | Shape                                                     |
|-------------------------------------|-------------------------------------------------------------------------------------------------------------------------------------------------------|-----------------------------------------------------------|
| `initializationOptions.settings`    | Once, when the client starts the server                                                                                                               | The nested object, or the nested object under a `dsc` key |
| `initializationOptions.dsc`         | Once, when the client starts the server                                                                                                               | The nested object. Used when `settings` is absent         |
| Answer to `workspace/configuration` | When the server asks, at the start and after every `workspace/didChangeConfiguration`. Only clients that announce `workspace.configuration` are asked | The nested object for the section `dsc`                   |
| `workspace/didChangeConfiguration`  | Whenever the client sends it                                                                                                                          | `{ "settings": { "dsc": { ... } } }`                      |

Settings that arrive later are laid over the ones from `initializationOptions`, one setting at a time. A setting that the later message leaves out, or sets to `null`, keeps its value from the start.

## Settings that restart discovery

Changing `path`, `discovery.adaptedResources` or `discovery.useMcp` makes the server find `dsc` again and list the resources again. The other settings take effect with the next request.

<!-- Link reference definitions -->
[01]: ../how-to/change-the-settings.md
