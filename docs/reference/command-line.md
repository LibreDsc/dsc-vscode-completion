# Command line

Reference for the command `dsc-language-server`, which the npm package `@libredsc/dsc-language-server` installs. To install it, see [Install the language server][01].

## Syntax

```text
dsc-language-server <transport>
dsc-language-server --version
dsc-language-server --help
```

## Transports

Exactly one transport is needed. It decides how the client and the server exchange messages. The server behaves the same with every transport.

| Option            | Description                                                                                                                         |
|-------------------|-------------------------------------------------------------------------------------------------------------------------------------|
| `--stdio`         | Messages go over standard input and standard output. This is what an editor or an agent uses when it starts the server as a command |
| `--node-ipc`      | Messages go over the Node.js channel to the process that started the server. The VS Code extension uses this                        |
| `--socket=<port>` | The server connects to a socket on the given port                                                                                   |
| `--pipe=<name>`   | The server connects to a named pipe                                                                                                 |

## Other options

| Option                    | Description                                                                                                                                    |
|---------------------------|------------------------------------------------------------------------------------------------------------------------------------------------|
| `--version`, `-v`         | Writes the version to standard output and exits                                                                                                |
| `--help`, `-h`            | Writes the usage to standard output and exits                                                                                                  |
| `--clientProcessId=<pid>` | The process ID of the client. The server exits when that process is gone. Most clients pass the process ID in the `initialize` request instead |

## Exit codes

| Code | Meaning                                                                                                                           |
|------|-----------------------------------------------------------------------------------------------------------------------------------|
| `0`  | The client sent `shutdown` and then `exit`, or `--version` or `--help` was used                                                   |
| `1`  | No transport was given, or the client sent `exit` without `shutdown`. Without a transport, the usage is written to standard error |

## Output

With `--stdio`, standard output carries only protocol messages. Log messages go to the client as `window/logMessage` notifications, or as `dsc/log` notifications when the client asks for those. See [Notifications and commands][02].

## Requirements

| Requirement           | Detail                                                                                                                                                                                            |
|-----------------------|---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| Node.js               | 22 or later                                                                                                                                                                                       |
| Microsoft DSC (`dsc`) | In `PATH`, or set with the `path` setting. Without `dsc` the server still reports problems in the structure of a document and in expressions, with the functions and the schema it carries itself |

## Without the npm package

The VS Code extension carries the same server as the file `out/server.js`. It can be started with Node.js directly:

```sh
node out/server.js --stdio
```

Started this way, `--version` answers `unknown`.

<!-- Link reference definitions -->
[01]: ../how-to/install-the-language-server.md
[02]: notifications-and-commands.md
