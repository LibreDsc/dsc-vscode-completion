# Which files the language server answers for

This page explains how the language server tells a configuration document from any other YAML or JSON file, and why it has to.

## The problem

A configuration document has no file type of its own. It is a `.yaml` or a `.json` file, like a pipeline definition, a Kubernetes manifest or a `package.json`.

VS Code can select files by a pattern, so the extension only tells the server about files named `*.dsc.yaml` and the like. Most other clients select by file type or by the last extension only. They tell the server about every YAML and JSON file that is opened. A server that answered for all of them would report problems in files it knows nothing about.

So the server decides for itself.

## How the server decides

The server looks at a document in two steps.

1. **The format.** The document must be YAML or JSON. The server goes by the language the client names (`yaml`, `json` or `jsonc`). Editors name languages in their own way, so when the name says nothing, the extension of the file decides.
2. **The kind.** The document is a configuration document when one of these is true:

    | Check                                                                                      | Example                                                                                              |
    |--------------------------------------------------------------------------------------------|------------------------------------------------------------------------------------------------------|
    | The file name is one that DSC tooling uses                                                 | `web.dsc.yaml`, `web.dsc.yml`, `web.dsc.json`, `web.dsc.config.yaml`, `web.dsc.config.json`          |
    | The document has a `$schema` of its own that is the schema of a DSC configuration document | `$schema: https://aka.ms/dsc/schemas/v3/bundled/config/document.json` in a file named `machine.yaml` |

The name is checked first. Upper and lower case make no difference. Only when the name doesn't settle it does the server read the start of the document, the first 4,096 characters, for a `$schema`.

The `$schema` has to be a property of the document itself. A file can mention the address of the schema without being a configuration document, so these don't count:

| Where the `$schema` is               | Example                                                                 |
|--------------------------------------|-------------------------------------------------------------------------|
| In a comment                         | `# $schema: https://aka.ms/dsc/schemas/v3/bundled/config/document.json` |
| In a block of text                   | A pipeline with a script that writes a configuration document           |
| In a nested object                   | A JSON file with a configuration document under the property `template` |
| In a later document of the same file | A YAML file with several documents, separated by `---`                  |

Every address that Microsoft DSC publishes the schema at is recognized: the short `aka.ms/dsc/schemas/...` addresses and the files in the DSC repository, for every version, plain or bundled. Other DSC schemas, such as the one of a resource manifest, don't make a file a configuration document.

## What happens with other files

For a file that is not a configuration document the server returns nothing: no suggestions, no hover, no highlighting, no problems and no error. It also doesn't start `dsc` for such a file.

The decision is made again with every request, because a file can change kind while you edit it:

- When you add the `$schema` of a configuration document to `machine.yaml`, the server starts to answer for it.
- When you remove or change that `$schema`, the server takes the problems it reported away and goes quiet.

## In VS Code

The VS Code extension still selects files by name. A file that is only recognizable by its `$schema` gets help in other editors and not in VS Code. Selecting by content would mean that VS Code sends every YAML and JSON file to the server, which the pattern avoids today.
