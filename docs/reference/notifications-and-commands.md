# Notifications and commands

Reference for what the language server adds to the Language Server Protocol: two notifications, two commands and one request. A client can ignore all of them. The VS Code extension uses them for its status bar, its log and its run commands.

## dsc/status notification

Sent by the server when what it knows about the `dsc` installation changes. The same status is not sent twice in a row.

| Property        | Type    | Description                                                                                                                                     |
|-----------------|---------|-------------------------------------------------------------------------------------------------------------------------------------------------|
| `state`         | string  | `idle` before a configuration document was opened, `loading` while resources are listed, `ready`, `notFound` when there is no `dsc`, or `error` |
| `dscPath`       | string  | The `dsc` executable in use. Absent when none was found                                                                                         |
| `dscVersion`    | string  | The version that `dsc --version` reports                                                                                                        |
| `canResolve`    | boolean | This `dsc` has `dsc config resolve`                                                                                                             |
| `resourceCount` | number  | The number of resources that are known                                                                                                          |
| `adaptedCount`  | number  | How many of those come from an adapter                                                                                                          |
| `functionCount` | number  | The number of expression functions that are known                                                                                               |
| `lastRefresh`   | string  | When discovery last finished, as an ISO 8601 time                                                                                               |
| `error`         | string  | What went wrong, when `state` is `error`                                                                                                        |
| `activity`      | string  | What discovery is doing now, for example `Listing resources`                                                                                    |

## dsc/log notification

Sent instead of `window/logMessage` to a client that sets `logNotifications` in the [initialization options][01].

| Property  | Type   | Description                                 |
|-----------|--------|---------------------------------------------|
| `level`   | string | `trace`, `debug`, `info`, `warn` or `error` |
| `message` | string | The message                                 |

With `window/logMessage`, the levels `trace` and `debug` both arrive as debug messages.

## Commands

The server announces these commands in `executeCommandProvider` and carries them out through `workspace/executeCommand`. Neither takes arguments. Both answer when the work is done, with the status of the `dsc/status` notification.

| Command                 | Description                                                         |
|-------------------------|---------------------------------------------------------------------|
| `dsc.server.refresh`    | Finds `dsc` again and asks it and every adapter for their resources |
| `dsc.server.clearCache` | Forgets everything in the cache, then discovers again               |

Asking every adapter can take minutes. A client that shows progress should not expect a quick answer.

## dsc/runContext request

Sent by a client that runs `dsc` itself, to learn what the server already found out. The VS Code extension sends it before every run command.

Parameters:

| Property | Type     | Description                                       |
|----------|----------|---------------------------------------------------|
| `types`  | string[] | The resource types the client wants to know about |

Result:

| Property       | Type     | Description                                                                                                                                                   |
|----------------|----------|---------------------------------------------------------------------------------------------------------------------------------------------------------------|
| `status`       | object   | The status of the `dsc/status` notification                                                                                                                   |
| `resources`    | object[] | What is known about the requested types: type, kind, version, capabilities and JSON schema. Types that are not known are left out                             |
| `securityHost` | object   | Whether the server runs as administrator (root on Linux and macOS): `{ "elevated": true, "account": "administrator" }`. Absent when it could not be found out |

Before it answers, the server waits until `dsc` has listed its resources and the schemas of the requested types have been read. It does not wait for the adapters.

<!-- Link reference definitions -->
[01]: initialization-options.md
