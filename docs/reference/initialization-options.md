# Initialization options

Reference for what a client can pass to the language server in the `initializationOptions` of the `initialize` request. Every option is optional. A client that passes nothing gets a server that works with the default settings.

Most of what the server needs to know about a client comes from the client capabilities, which are part of the protocol. See [Language server features][01]. The options on this page cover what the protocol has no capability for.

## Options

| Option                 | Type    | Default              | Description                                                                                                                                                                                    |
|------------------------|---------|----------------------|------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| `settings`             | object  | none                 | The settings to start with. See [Settings][02] for the names and the shape. The same object under a `dsc` key is accepted too                                                                  |
| `dsc`                  | object  | none                 | The same settings, named after their section. For a client that sends one object as its initialization options and again as its settings, as Helix does. `settings` wins when both are present |
| `retriggerCommand`     | string  | none                 | A command of the client that opens the suggestion list again. The server attaches it to suggestions that end where a value is expected, such as `type:`. Without it nothing is attached        |
| `refreshCommand`       | string  | `dsc.server.refresh` | The command that the quick fix **Refresh DSC resources** runs. A client that has its own refresh command, for example one that shows progress, names it here                                   |
| `runCommands`          | boolean | `false`              | The client has the commands that run a document (`dsc.config.*` and `dsc.instance.*`). Only then does the server announce and send code lenses, because the lenses point at those commands     |
| `expressionTokenTypes` | boolean | `false`              | Use the server's own token types for the parts of an expression instead of the standard ones. See [Token types](#token-types)                                                                  |
| `logNotifications`     | boolean | `false`              | Send log messages as `dsc/log` notifications, which keep the exact level, instead of `window/logMessage`. See [Notifications and commands][03]                                                 |

## Example

```json
{
  "settings": {
    "path": "/usr/local/bin/dsc",
    "discovery": { "adaptedResources": false },
    "hover": { "showValues": false }
  }
}
```

## Token types

By default the server reports the parts of an expression with standard token types, which every editor that highlights through a language server knows.

| Part of an expression                                             | Standard type | With `expressionTokenTypes` |
|-------------------------------------------------------------------|---------------|-----------------------------|
| The outer `[` and `]`                                             | `operator`    | `dscExpressionBracket`      |
| Parentheses, index brackets, commas and dots                      | `operator`    | `dscExpressionPunctuation`  |
| The namespace of a user-defined function                          | `namespace`   | `dscExpressionNamespace`    |
| A function name                                                   | `function`    | `dscExpressionFunction`     |
| A property after a dot                                            | `property`    | `dscExpressionProperty`     |
| A resource type in `resourceId()`                                 | `type`        | `type`                      |
| The name in `parameters()`                                        | `parameter`   | `parameter`                 |
| The name in `variables()`, and an instance name in `resourceId()` | `variable`    | `variable`                  |
| Other text in quotes, and the quotes themselves                   | `string`      | `string`                    |
| A number                                                          | `number`      | `number`                    |
| `true` and `false`                                                | `keyword`     | `keyword`                   |

A function that `dsc` provides also has the modifier `defaultLibrary`.

The server's own types tell the outer brackets apart from the punctuation inside. They only mean something to a client that was told how to color them. The VS Code extension does that in its `package.json` and sets `expressionTokenTypes` to `true`.

## What the VS Code extension passes

| Option                 | Value                                     |
|------------------------|-------------------------------------------|
| `settings`             | The `dsc` section of the VS Code settings |
| `retriggerCommand`     | `editor.action.triggerSuggest`            |
| `refreshCommand`       | `dsc.refresh`                             |
| `runCommands`          | `true`                                    |
| `expressionTokenTypes` | `true`                                    |
| `logNotifications`     | `true`                                    |

<!-- Link reference definitions -->
[01]: language-server-features.md
[02]: settings.md
[03]: notifications-and-commands.md
