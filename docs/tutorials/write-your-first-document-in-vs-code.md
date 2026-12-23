# Write your first document in VS Code

In this tutorial we will write a small configuration document in VS Code, let the extension point out a mistake, fix it, and run the document. At the end we will know where the suggestions come from and how to see what a document does before we apply it.

The document uses the resource `Microsoft.DSC.Debug/Echo`, which comes with `dsc` and only returns what we give it. Nothing on the computer is changed.

We need:

- [Microsoft DSC][01] installed. `dsc --version` in a terminal shows 3.4.0-preview.5 or later.
- [VS Code][02] with the extension **Desired State Configuration Completion** installed from the Marketplace.

## Step 1: create the document

1. In VS Code, we create a file named `hello.dsc.yaml`.

    The name matters. The extension works in files that end with `.dsc.yaml`, `.dsc.json` and a few more.

2. In the empty file, we press **Ctrl+Space** and choose **DSC configuration document**.

    ![The suggestion list in an empty file, with DSC configuration document at the top][img-new-document]

The extension inserts the `$schema` and the start of a first resource instance, and puts the cursor on the name.

3. We type `Greeting` as the name and press **Tab**. The cursor moves to `type:`.

4. We press **Ctrl+Space**.

The list of resource types opens. These are the resources `dsc` finds on our computer. The first time, the list can take a moment: the **DSC** item in the status bar spins while the resources are discovered.

5. We type `echo` and choose `Microsoft.DSC.Debug/Echo`.

    ![The list of resource types after typing echo, with Microsoft.DSC.Debug/Echo at the top][img-resource-types]

    The list has every resource type with the letters of `echo` in it. Ours shows the resources of our own computer, so it can be longer.

The extension adds `properties:` with `output` and `showSecrets`, the two properties the resource says it has.

## Step 2: write an expression

1. We remove the line with `showSecrets`, add a parameter and a variable above `resources:`, and use the parameter in `output`, so that the document looks like this:

    ```yaml
    $schema: https://aka.ms/dsc/schemas/v3/bundled/config/document.json
    parameters:
      environment:
        type: string
        defaultValue: prod
    variables:
      unused: 1
    resources:
      - name: Greeting
        type: Microsoft.DSC.Debug/Echo
        properties:
          output: "[concat('web-', parameters('environment'))]"
    ```

2. We look at the expression. Its parts have their own colors: the function `concat`, the name `environment` and the brackets.

3. We point at `concat`.

The hover shows what the function does, and below that its value: `web-prod`. The extension asked `dsc` to work the expression out, without running any resource.

![The hover of concat with its description and the value web-prod][img-hover]

## Step 3: fix a problem

Now we look at `unused` under `variables:`. It is shown faded, and the **Problems** panel says `Variable 'unused' is never used.`

1. We put the cursor on `unused` and press **Ctrl+.** (**Cmd+.** on macOS).
2. We choose **Remove variable 'unused'**.

    ![The quick fix Remove variable 'unused' below the faded variable][img-quick-fix]

The variable is gone, and so is `variables:`, which would have been empty.

3. We change `concat` to `notAFunction` and wait a moment.

The name gets a wavy line, and the **Problems** panel says `Unknown function 'notAFunction'.` The extension knows the functions of the `dsc` we have installed.

4. We change it back to `concat`. The problem disappears.

## Step 4: see what the document turns into

1. We select **Resolve** at the top of the document.

A read-only document opens next to ours. The parameter is gone and the expression is worked out: `output` is now `web-prod`. This is what `dsc` would run.

![The document on the left and the resolved document on the right, where output is web-prod][img-resolved]

## Step 5: run the document

1. We select **Get** at the top of the document.

`dsc` reads the current state of every resource instance, and the result opens next to the document. For `Greeting` it shows `output: web-prod`. A notification says how the run went.

![The result of Get next to the document, and the notification about the run][img-get]

2. We run **DSC: Show Log** from the Command Palette.

The **Microsoft DSC** output channel shows the command line that was used and what `dsc` reported.

## What we did

We wrote a configuration document with suggestions that come from the resources on our own computer, saw the value of an expression before running anything, fixed two problems, and ran the document from the editor.

## Next steps

- [Run a document from VS Code][03] for testing, previewing and applying a document.
- [Features in VS Code][04] for everything the extension suggests and checks.
- [How the language server works][05] for where the suggestions come from.

<!-- Link reference definitions -->
[01]: https://learn.microsoft.com/powershell/dsc/overview
[02]: https://code.visualstudio.com/
[03]: ../how-to/run-a-document-from-vs-code.md
[04]: ../reference/vs-code-features.md
[05]: ../explanation/how-the-language-server-works.md

<!-- Pictures: taken with scripts/capture-docs-images.js -->
[img-new-document]: ../assets/images/vscode/new-document.png
[img-resource-types]: ../assets/images/vscode/resource-types.png
[img-hover]: ../assets/images/vscode/hover.png
[img-quick-fix]: ../assets/images/vscode/quick-fix.png
[img-resolved]: ../assets/images/vscode/resolved.png
[img-get]: ../assets/images/vscode/get.png
