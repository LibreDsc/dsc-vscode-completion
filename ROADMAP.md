# Roadmap

Ideas for making configuration documents easier to write, from a review on 2026-12-10 of this
extension at v2026.4.0 against PowerShell/DSC `main` (3.4-preview.5). Nothing here is built yet.

"Confirmed" means a test document was run through the language core in `src/language` and it
produced no diagnostic or no completion.

Each section has an example of what doesn't work. The `today` comments were reproduced on
2026-12-10 with the language core and dsc 3.4.0-preview.3, or follow directly from the source.
Where an example needs a resource with a particular schema it uses `Contoso/WebSite`, which is
made up.

## Bugs

- [ ] **Actions are not discovered.** The registry lists resources with `dsc resource list`, and
  actions come from `dsc action list`. On dsc 3.4.0-preview.3,
  `Microsoft.System.Action/TerminateProcess` is not in the resource list, so an instance of it
  is reported as "not found" and gets no property completion. Asking for its schema with
  `dsc resource schema` fails too. The action list already carries `inputSchema` and
  `supportedOperations`.
- [ ] **`lambda()` is reported as taking no arguments.** `dsc function list` declares `lambda` with
  `minArgs: 0` and `maxArgs: 0` because the engine handles it specially, so a valid
  `[map(createArray(1, 2), lambda('x', mul(lambdaVariables('x'), 2)))]` gets
  `'lambda' expects no arguments but got 2`. Reproduced with the eight documents in
  `dsc/tests/config/dsc_lambda.tests.ps1` of the DSC repository.

Example: both instances are valid, and both get a warning.

```yaml
$schema: https://aka.ms/dsc/schemas/v3/bundled/config/document.json
resources:
  - name: Stop notepad
    # today: "Resource type 'Microsoft.System.Action/TerminateProcess' was not found by dsc on
    #        this machine."
    type: Microsoft.System.Action/TerminateProcess
    properties:
      name: notepad   # today: `name` and `pid` are not offered
  - name: Doubled
    type: Microsoft.DSC.Debug/Echo
    properties:
      # today: "'lambda' expects no arguments but got 2."
      output: "[map(createArray(1, 2), lambda('x', mul(lambdaVariables('x'), 2)))]"
```

## Parameter, variable and dependency checks

No engine dependency. All confirmed missing.

- [ ] Parameters and variables that are never used
- [ ] `defaultValue` of a different type than the parameter declares
- [ ] `defaultValue` outside `allowedValues`, and `minValue` above `maxValue`
- [ ] A password-like default in a plain `string` parameter instead of `secureString`
- [ ] Completion of `allowedValues` where a `defaultValue` is typed
- [ ] Circular and duplicate `dependsOn` entries
- [ ] A `condition` that is a plain string instead of an expression
- [ ] JSON schema constraints on resource properties: `pattern`, `minimum`, `maximum`,
  `minLength`, `maxLength`, `minItems`, `uniqueItems`. Today only type, enum, required and unknown
  properties are checked

Example: this document gets no diagnostic. The schema of `Contoso/WebSite`
declares `name` with `pattern: ^[a-z][a-z0-9-]*$` and `maxLength: 15`, `port` with
`minimum: 1` and `maximum: 65535`, and `bindings` with `uniqueItems: true`.

```yaml
$schema: https://aka.ms/dsc/schemas/v3/bundled/config/document.json
parameters:
  environment:
    type: string
    allowedValues: [dev, prod]
    defaultValue: test          # today: not reported that `test` is not an allowed value,
                                #        and `dev` and `prod` are not offered while typing it
  instanceCount:                # today: not reported that the parameter is never used
    type: int
    defaultValue: three         # today: not reported that this is not an int
    minValue: 10
    maxValue: 1                 # today: not reported that this is below minValue
  adminPassword:                # today: not reported that the parameter is never used
    type: string                # today: no hint to use secureString for a secret
    defaultValue: P@ssw0rd!
variables:
  unusedRegion: westeurope      # today: not reported that the variable is never used
resources:
  - name: First
    type: Microsoft.DSC.Debug/Echo
    dependsOn:
      # today: not reported that First and Second depend on each other
      - "[resourceId('Microsoft.DSC.Debug/Echo', 'Second')]"
    properties:
      output: "[parameters('environment')]"
  - name: Second
    type: Microsoft.DSC.Debug/Echo
    condition: "true"           # today: not reported that this is text, not an expression
    dependsOn:
      - "[resourceId('Microsoft.DSC.Debug/Echo', 'First')]"
      - "[resourceId('Microsoft.DSC.Debug/Echo', 'First')]"   # today: duplicate not reported
    properties:
      output: two
  - name: Site
    type: Contoso/WebSite
    properties:
      name: My Web Site Number One   # today: pattern and maxLength are not checked
      port: 70000                    # today: maximum is not checked
      bindings: [http, http]         # today: uniqueItems is not checked
```

## Navigation

No engine dependency. None of these providers is registered in `src/extension.ts`.

- [ ] Go to Definition and Find References for parameters, variables, resource instances and
  user-defined functions
- [ ] Rename for the same symbols
- [ ] Outline (document symbols) with the parameters, variables, instances and outputs

Example: this extension gives F12, Shift+F12 and F2 nothing to work with in this document, and
adds nothing to the Outline view.

```yaml
$schema: https://aka.ms/dsc/schemas/v3/bundled/config/document.json
parameters:
  environment:                  # wanted: F2 renames the parameter and its use two lines down;
    type: string                #         Shift+F12 lists that use
variables:
  # wanted: F12 on 'environment' jumps to the parameter above
  siteName: "[concat('web-', parameters('environment'))]"
resources:
  - name: Site
    type: Microsoft.DSC.Debug/Echo
    properties:
      output: "[variables('siteName')]"   # wanted: F12 on 'siteName' jumps to the variable
  - name: After
    type: Microsoft.DSC.Debug/Echo
    dependsOn:
      # wanted: F12 on 'Site' jumps to the instance; renaming the instance updates this line
      - "[resourceId('Microsoft.DSC.Debug/Echo', 'Site')]"
    properties:
      output: done
```

## Multi-file authoring

- [ ] **Ctrl+click on file paths**: open the file that `configurationFile` or `parametersFile` of
  `Microsoft.DSC/Include` points at, resolved from the folder of the document like dsc does.
  Asked for by a developer on 2026-12-10. No engine dependency
- [ ] **Include**: path completion for `configurationFile` and `parametersFile`, and a check of
  the passed `parameters` against the parameters the included document declares
- [ ] **Parameters files**: completion and validation of `*.dsc.parameters.yaml` against the
  declarations of the document next to it, and a picker for which parameters file a run uses
- [ ] **Configuration resources**: treat `*.dsc.configResource.{yaml,yml,json}` as configuration
  documents, including their `manifest` block. `src/config.ts` does not match these files.
  Configuration resources are in the DSC source from 3.4-preview.5
- [ ] Completion of the properties read from a `reference()` to a configuration resource or an
  action, whose state comes from declared outputs and `outputSchema` rather than a resource schema

Example: four files in one folder. `base.dsc.yaml` declares a parameter `environment`, and
`greeting.dsc.configResource.yaml` is based on the example in `dsc/examples/config-resources` of
the DSC repository, which publishes `Example/Greeting`. The extension only works in files named
`*.dsc.yaml` or `*.dsc.config.yaml`, and their `.yml` and `.json` forms.

```yaml
# web.dsc.yaml
$schema: https://aka.ms/dsc/schemas/v3/bundled/config/document.json
parameters:
  environment:
    type: string
resources:
  - name: Base
    type: Microsoft.DSC/Include
    properties:
      # today: completion offers `<string>` instead of the files in the folder, and
      #        Ctrl+click does not open base.dsc.yaml
      configurationFile: base.dsc.yaml
      parameters:
        # today: the typo is not reported, although base.dsc.yaml declares `environment`
        enviroment: "[parameters('environment')]"
  - name: greeting
    type: Example/Greeting
    properties:
      greeting: Hello
outputs:
  text:
    type: string
    # today: `greeting` is not offered after the dot
    value: "[reference(resourceId('Example/Greeting', 'greeting')).greeting]"
```

```yaml
# web.dev.parameters.yaml
# today: the extension does nothing in this file, because of its name.
#        A run of web.dsc.yaml doesn't use it either: only `web.dsc.parameters.*`,
#        `web.parameters.*` and `web.dsc.config.parameters.*` are looked for.
parameters:
  enviroment: prod   # wanted: reported, web.dsc.yaml declares `environment`
```

```yaml
# greeting.dsc.configResource.yaml
# today: no completion, validation, hover or expression highlighting in this file, because
#        of its name
$schema: https://aka.ms/dsc/schemas/vNext/bundled/configResource/configResource.json
manifest:
  type: Example/Greeting
  version: 1.0.0
  operations: [get, set, test]
parameters:
  greeting:
    type: string
    defaultValue: Hello, World!
resources:
  - name: message
    type: Microsoft.DSC.Debug/Echo
    properties:
      output: "[parameters('greeting')]"
outputs:
  greeting:
    type: string
    value: "[reference(resourceId('Microsoft.DSC.Debug/Echo', 'message')).output]"
```

## Show what the document becomes

dsc 3.4.0-preview.3 has no `dsc config resolve` and no `--parameter`; both are in the DSC source
from 3.4-preview.5, so the items that use them need feature detection.

- [ ] **Preview resolved document**: a command built on `dsc config resolve`, which expands
  includes, parameters, variables and copy loops without invoking a resource
- [ ] **Expression values on hover**: `invoke_dsc_expression` on the dsc server of 3.4.0-preview.3
  evaluated `[concat('web-', string(add(1, 2)))]` in 3 ms, but it knows nothing about the
  parameters and variables of the document. Full values need `resolve`. Newer versions of
  `dsc function list` mark the functions that can't be evaluated ahead of a run with
  `requiresRuntime`
- [ ] Prompt for parameters without a default when running, using `--parameter NAME VALUE`

Example: there is no way to see from the editor what this document turns into.

```yaml
$schema: https://aka.ms/dsc/schemas/v3/bundled/config/document.json
parameters:
  environment:
    type: string
    defaultValue: dev
variables:
  siteName: "[concat('web-', parameters('environment'))]"
resources:
  - name: "[format('Site {0}', copyIndex())]"
    type: Microsoft.DSC.Debug/Echo
    copy:
      name: sites
      count: 2
    properties:
      # today: hovering 'siteName' shows the text of the variable,
      #        "[concat('web-', parameters('environment'))]"
      # wanted: the hover shows the value, `web-dev`
      output: "[variables('siteName')]"
```

Today no command shows the resolved document. The preview should show the two Echo instances the
copy loop produces, `Site 0` and `Site 1`, each with `output: web-dev`.

Remove `defaultValue: dev` and run **DSC: Get Current State** without a parameters file: today dsc
exits with code 4 and
`Parameter input failure: Parser: Parameter 'environment' not found in context`. The extension
should ask for the value instead.

## Smaller ideas

- [ ] Warn before a run when the document or an instance asks for `securityContext: elevated`
  and VS Code is not elevated
- [ ] `requireVersion` that the installed resource doesn't satisfy, and `directives.version` that
  the installed dsc doesn't satisfy
- [ ] `_exist: false` on a resource without the `delete` capability
- [ ] "Add resource from this machine": pick an existing instance from `dsc resource export` and
  insert it, next to the existing whole-document export

Example: this document gets no diagnostic. `Contoso/WebSite` is installed as version 1.2.0 with
the capabilities `get` and `set`.

```yaml
$schema: https://aka.ms/dsc/schemas/v3/bundled/config/document.json
directives:
  version: ">=99.0.0"           # today: not compared with the installed dsc
  securityContext: elevated     # today: Apply starts dsc without checking that VS Code is elevated
resources:
  - name: Site
    type: Contoso/WebSite
    requireVersion: ">=2.0.0"   # today: not compared with the installed 1.2.0
    properties:
      name: site
      _exist: false             # today: not reported that the resource can't delete
```

Adding something that already exists on the machine, such as the Spooler service, means typing
the instance with its `name`, `type` and key properties first. Only then does **Insert current
state** fill in the rest. **DSC: Export Configuration** is the other option, and it exports
every instance of every resource type in the document.

## Open decision: `dsc lint`

The checks above overlap with the rules of the `dsc lint` draft (PowerShell/DSC#1809). Two ways
to go:

1. Build them here now, and switch to the `lint_dsc_config` server tool once it is released.
   Until then there are two rule sets to keep aligned.
2. Wait for `dsc lint` and only map its diagnostics to editor ranges. The server tool leaves out
   `location`, so the JSON pointer in `path` has to be mapped to a range, which the extension can
   do.

The diagnostic codes in this extension are camelCase (`argumentType`,
`referenceWithoutDependsOn`), where `dsc lint` uses kebab-case (`invalid-argument-type`,
`reference-without-depends-on`). Renaming them to match is part of this decision.

Example: the same findings already go by two names.

| This extension              | `dsc lint`                     |
| :-------------------------- | :----------------------------- |
| `expression`                | `invalid-expression`           |
| `unknownFunction`           | `unknown-function`             |
| `argumentCount`             | `invalid-argument-count`       |
| `argumentType`              | `invalid-argument-type`        |
| `unknownParameter`          | `undefined-parameter`          |
| `unknownVariable`           | `undefined-variable`           |
| `unknownInstance`           | `unresolved-dependency`        |
| `referenceWithoutDependsOn` | `reference-without-depends-on` |
| `duplicateInstance`         | `duplicate-resource`           |
| `unknownResource`           | `unknown-resource-type`        |
| `deprecatedResource`        | `deprecated-resource`          |
