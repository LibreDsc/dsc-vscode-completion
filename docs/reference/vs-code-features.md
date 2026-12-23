# Features in VS Code

Reference for what the VS Code extension does in a configuration document. The suggestions, problems, hover and highlighting come from the language server and are also available in other editors. See [Language server features][01].

## Files

The extension works in files with these names, in YAML and in JSON. JSON with comments works when the file is opened in JSONC mode.

| Name                                    | Example               |
|-----------------------------------------|-----------------------|
| `*.dsc.yaml`, `*.dsc.yml`               | `web.dsc.yaml`        |
| `*.dsc.config.yaml`, `*.dsc.config.yml` | `web.dsc.config.yaml` |
| `*.dsc.json`                            | `web.dsc.json`        |
| `*.dsc.config.json`                     | `web.dsc.config.json` |

Upper and lower case in the name make no difference.

## Suggestions

| Where                         | What is suggested                                                                                                                                                   |
|-------------------------------|---------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| An empty document             | **DSC configuration document**: the `$schema` and a first resource instance                                                                                         |
| `type:` of an instance        | The resource types on this computer, as snippets with all properties or only the required ones                                                                      |
| `properties:` of an instance  | The properties of the resource at any depth, including nested objects and arrays of objects, with type and description                                              |
| The value of a property       | Allowed values, booleans, defaults and hints for the type                                                                                                           |
| The top level and an instance | The sections of a document, and keys such as `dependsOn` and `directives`                                                                                           |
| `parameters:`                 | Parameter types, and for `defaultValue` the `allowedValues` of the parameter                                                                                        |
| `dependsOn:`                  | A `resourceId()` entry for every other instance                                                                                                                     |
| Inside `[...]`                | Functions, and the parameters, variables and resource instances the document defines. After `reference(resourceId(...)).` the properties of the referenced resource |

![The properties of Microsoft.Windows/Registry suggested under properties][img-properties]

## Problems and quick fixes

Problems are reported while you type and appear in the **Problems** panel. Where the correction is clear, a quick fix is offered.

![A registry instance without keyPath, marked in the document and listed in the Problems panel][img-problem]

| Problem                                                                                           | Quick fix                                                                     |
|---------------------------------------------------------------------------------------------------|-------------------------------------------------------------------------------|
| An unknown resource type                                                                          | **Change to '...'** when a known type is close, and **Refresh DSC resources** |
| An unknown property, or a value that the resource doesn't allow                                   | **Change to '...'** when a known name or value is close                       |
| A required property that is missing                                                               | **Add the required properties**                                               |
| A value or an expression that YAML reads differently without quotes                               | **Quote the value**, **Quote the expression**                                 |
| A `condition` that is text and not an expression, so `dsc` always skips the item                  | **Change to "[true()]"**, for the texts `true` and `false`                    |
| An unknown function, parameter or variable in an expression                                       | **Change to '...'** when a known name is close                                |
| An argument of a kind the function doesn't accept                                                 | **Convert with string()**, where that solves it                               |
| A `reference()` to an instance that is missing from `dependsOn`                                   | **Add '...' to dependsOn**                                                    |
| A path in `Microsoft.DSC/Include` to a file that doesn't exist, or to a folder above the document |                                                                               |
| A `securityContext` that VS Code doesn't run in                                                   |                                                                               |
| A version of `dsc` or of a resource that the document requires and this computer doesn't have     |                                                                               |
| A parameter or variable that is never used (shown faded)                                          | A fix that removes it                                                         |

## Hover

Hover shows the description of a property, resource type, function, parameter or variable. In an expression it also shows the value that the function, parameter or variable works out to. See [Expression values][02].

On a version requirement, hover shows what this computer has and whether that is enough: the installed versions of the resource on `requireVersion`, and the version of `dsc` on `directives.version`.

![The hover of concat with its description and the value web-prod][img-hover]

## Expression highlighting

The parts of an expression get their own colors: functions, parameters, variables, resource types, properties and the brackets. The colors come from the active theme. Highlighting needs `editor.semanticHighlighting.enabled` to be on, or left to the theme.

![An expression in which concat, parameters and the brackets have their own colors][img-expression]

## Links

Hold **Ctrl** (**Cmd** on macOS) and select `configurationFile` or `parametersFile` in a `Microsoft.DSC/Include` instance to open the file. The link is there when the file exists.

## Adapters

Resources that an adapter provides, such as PowerShell and WMI resources, are discovered and suggested like other resources. Adapters are slow to answer, so they are asked once a day, or when you run **DSC: Refresh Resources**.

## Status bar

The **DSC** item in the status bar shows the version of `dsc`. It spins while resources are discovered and warns when `dsc` isn't found. Point at it for the number of resources and functions, and select it for the menu with all commands.

<!-- Link reference definitions -->
[01]: language-server-features.md
[02]: ../explanation/expression-values.md

<!-- Pictures: taken with scripts/capture-docs-images.js -->
[img-properties]: ../assets/images/vscode/properties.png
[img-problem]: ../assets/images/vscode/problem.png
[img-hover]: ../assets/images/vscode/hover.png
[img-expression]: ../assets/images/vscode/expression.png
