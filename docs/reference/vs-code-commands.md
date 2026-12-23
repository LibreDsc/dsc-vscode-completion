# Commands in VS Code

Reference for the commands of the VS Code extension. To use them, see [Run a document from VS Code][01].

## Command Palette

Open the Command Palette with **Ctrl+Shift+P** (**Cmd+Shift+P** on macOS). The run commands work on the configuration document in the active editor.

| Command                            | What it runs               | Description                                                                                                                                                                                                                                    |
|------------------------------------|----------------------------|------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| **DSC: Get Current State**         | `dsc config get`           | Shows the current state of every resource instance                                                                                                                                                                                             |
| **DSC: Test Desired State**        | `dsc config test`          | Compares the desired state with the actual state, side by side                                                                                                                                                                                 |
| **DSC: Preview Changes (What-If)** | `dsc config set --what-if` | Shows what applying the document would change. Nothing is changed                                                                                                                                                                              |
| **DSC: Apply Configuration**       | `dsc config set`           | Applies the document after you confirm. This changes the state of the computer                                                                                                                                                                 |
| **DSC: Export Configuration**      | `dsc config export`        | Opens the exported configuration in a new editor                                                                                                                                                                                               |
| **DSC: Preview Resolved Document** | `dsc config resolve`       | Shows what the document turns into: parameters bound, expressions evaluated, copy loops expanded and included documents embedded. Nothing is invoked or changed. Needs `dsc` 3.4.0-preview.5 or later; the command is hidden on older versions |
| **DSC: Refresh Resources**         |                            | Finds `dsc` again and lists the resources again, including the ones from adapters                                                                                                                                                              |
| **DSC: Clear Cache**               |                            | Clears the cache of resources and discovers everything again                                                                                                                                                                                   |
| **DSC: Show Commands**             |                            | Shows all commands in one menu. The same menu opens from the DSC item in the status bar and from the gear button in the editor title                                                                                                           |
| **DSC: Show Log**                  |                            | Opens the **Microsoft DSC** output channel                                                                                                                                                                                                     |
| **DSC: Open Settings**             |                            | Opens the settings of the extension                                                                                                                                                                                                            |

## Code lenses

The run commands also appear as links at the top of a configuration document. Every top-level resource instance has two more:

| Code lens                | Description                                                                                                                    |
|--------------------------|--------------------------------------------------------------------------------------------------------------------------------|
| **Get state**            | Reads the current state of that instance on its own                                                                            |
| **Insert current state** | Replaces the `properties` of the instance with its current state. Properties that the resource marks as read-only are left out |

The setting `dsc.codeLens.enabled` turns the code lenses off.

## What a run passes to dsc

| Situation                                                                              | What happens                                                                                                                                                           |
|----------------------------------------------------------------------------------------|------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| The document has unsaved changes, or was never saved                                   | The text on screen is passed to `dsc` through standard input                                                                                                           |
| The document declares parameters and a parameters file sits next to it                 | The file is passed with `--parameters-file`. The names that are looked for are `<name>.dsc.parameters.yaml` and `<name>.parameters.yaml`, also with `.yml` and `.json` |
| A parameter that the document reads has no default and no value in the parameters file | The command asks for the value. See [Enter the values that are missing][02]. The values are passed with `--parameters`, together with those of the parameters file     |
| The document or an instance requires a security context that VS Code doesn't run in    | The command asks before it starts `dsc`, which would refuse the run                                                                                                    |
| Any run                                                                                | The trace level of `dsc.run.traceLevel` is passed. The trace messages appear in the **Microsoft DSC** output channel                                                   |

## Results

| Command            | Where the result appears                                                                                                                                    |
|--------------------|-------------------------------------------------------------------------------------------------------------------------------------------------------------|
| Get, **Get state** | A read-only document next to the editor                                                                                                                     |
| Test               | A side-by-side comparison: the desired state on the left, the actual state on the right                                                                     |
| What-if            | A side-by-side comparison: the current state on the left, the state after the change on the right                                                           |
| Apply              | A side-by-side comparison: the state before the change on the left, the state after it on the right                                                         |
| Export             | A new, unsaved YAML document                                                                                                                                |
| Resolve            | A read-only document. It contains the values the document was resolved with, including those of `secureString` and `secureObject` parameters, as plain text |

What-if and apply show one read-only document instead of a comparison when `dsc` doesn't return a state from before and after the change.

Results are kept in memory and are not written to disk.

<!-- Link reference definitions -->
[01]: ../how-to/run-a-document-from-vs-code.md
[02]: ../how-to/run-a-document-from-vs-code.md#enter-the-values-that-are-missing
