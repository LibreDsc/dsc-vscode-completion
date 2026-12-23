# Run a document from VS Code

To get, test, preview, apply or export a configuration document without leaving the editor, use the run commands of the VS Code extension. The extension starts `dsc` for you and shows the result next to the document.

## Prerequisites

- The extension is installed and `dsc` is found. The **DSC** item in the status bar shows the version of `dsc`.
- A configuration document is open, for example `web.dsc.yaml`.

## See the current state

1. Select **Get** at the top of the document, or run **DSC: Get Current State** from the Command Palette.
2. Read the result in the document that opens next to the editor. It lists every resource instance with its current state.

![The result of Get next to the document, and the notification about the run][img-get]

To read one instance only, select **Get state** above that instance.

## Compare the desired state with the actual state

1. Run **DSC: Test Desired State**.
2. Read the comparison that opens: the desired state on the left, the actual state on the right. The notification says how many instances are not in the desired state.

## Preview and apply changes

1. Run **DSC: Preview Changes (What-If)** to see what applying the document would change. Nothing is changed.
2. Run **DSC: Apply Configuration** when the preview is what you expect.
3. Confirm with **Apply**. From the same dialog, **Preview Changes** runs the preview instead.

![The preview of the changes for a registry value that doesn't exist yet][img-what-if]

> [!WARNING]
> **DSC: Apply Configuration** changes the state of the computer. There is no undo.

## Start from how the computer is configured today

1. Add an instance with its `name` and `type`, and the properties that identify what it manages.
2. Select **Insert current state** above the instance.

The `properties` of the instance are replaced with the current state. Properties that the resource marks as read-only are left out.

## See what a document turns into

Run **DSC: Preview Resolved Document** to see the document after `dsc` worked it out: parameters bound, expressions evaluated, copy loops expanded and included documents embedded. No resource is invoked.

> [!NOTE]
> The preview shows the values of `secureString` and `secureObject` parameters as plain text. It is read-only and is not saved to disk.

This command needs `dsc` 3.4.0-preview.5 or later. On older versions it is hidden.

## Pass parameters

Put a parameters file next to the document. When the document declares parameters, the file is passed to every run.

| Document       | Parameters file                                    |
|----------------|----------------------------------------------------|
| `web.dsc.yaml` | `web.dsc.parameters.yaml` or `web.parameters.yaml` |

The extensions `.yml` and `.json` work too. The log names the file that was used.

### Enter the values that are missing

A run asks for every value it would fail without: a parameter that an expression in the document reads, that has no `defaultValue`, and that the parameters file doesn't set.

1. Run a command, for example **DSC: Get Current State**.
2. Answer the question for each parameter.

    | Parameter                              | Question                                                          |
    |----------------------------------------|-------------------------------------------------------------------|
    | With `allowedValues`, or of type `bool` | A list to pick from                                               |
    | `secureString` or `secureObject`       | A box that hides what you type                                    |
    | `int`                                  | A box that takes a whole number within `minValue` and `maxValue`  |
    | `array`, `object` or `secureObject`    | A box that takes JSON, such as `["a", "b"]` or `{"key": "value"}` |
    | `string`                               | A box that takes text within `minLength` and `maxLength`          |

3. Press **Esc** on a question to call the run off.

The next run of the same document offers what you entered before, so that **Enter** takes it again. Secure values are not kept and are asked for every time. **Get state** and **Insert current state** on an instance only ask for the parameters that instance needs.

> [!NOTE]
> The values you enter are passed to `dsc` on its command line, with `--parameters`. The log shows `***` in place of the value of a secure parameter. A program on your computer that can read the command line of another process can read the values while `dsc` runs.

## Run a document that requires a security context

A document or an instance can require to run as administrator (root on Linux and macOS) with `securityContext: elevated`, or without those rights with `restricted`. `dsc` is started by VS Code and runs the way VS Code does.

1. Look for a marked `securityContext` line. It means VS Code doesn't run the way the document requires.
2. Start VS Code as administrator, or without administrator rights, as the message says.
3. Run the command again.

A run command asks before it starts a run that `dsc` would refuse. **DSC: Preview Resolved Document** invokes nothing and runs either way.

## See what dsc reported

Run **DSC: Show Log** to open the **Microsoft DSC** output channel. It shows the command line of every run and the trace messages of `dsc`. To see more, set `dsc.run.traceLevel` to `info` or `debug`.

For every command and what it passes to `dsc`, see [Commands in VS Code][01].

<!-- Link reference definitions -->
[01]: ../reference/vs-code-commands.md

<!-- Pictures: taken with scripts/capture-docs-images.js -->
[img-get]: ../assets/images/vscode/get.png
[img-what-if]: ../assets/images/vscode/what-if.png
