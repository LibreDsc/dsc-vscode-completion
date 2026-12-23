# Expression values

This page explains where the value in a hover comes from, why some values can't be shown, and what is never shown.

## What you see

When you hover a function in an expression, the hover shows what that call works out to. When you hover the name in `parameters('...')` or `variables('...')`, it shows the value of that parameter or variable.

```yaml
parameters:
  environment:
    type: string
    defaultValue: prod
resources:
  - name: Greeting
    type: Microsoft.DSC.Debug/Echo
    properties:
      output: "[concat('web-', parameters('environment'))]"
```

Hovering `concat` shows `web-prod`. Hovering `environment` shows `prod`.

## Where the value comes from

The value is worked out by `dsc config resolve`, the command that turns a document into what `dsc` would run: parameters bound, expressions evaluated, copy loops expanded. The command invokes no resource and changes nothing on the computer. It needs `dsc` 3.4.0-preview.5 or later.

When a parameters file sits next to the document, it is used. The hover names the file when a value comes from it. These are the names the server looks for, each also with `.yml` and `.json`:

| Document                                                          | Parameters file                                    |
|-------------------------------------------------------------------|----------------------------------------------------|
| `web.dsc.yaml`                                                    | `web.dsc.parameters.yaml` or `web.parameters.yaml` |
| `machine.yaml`, a configuration document because of its `$schema` | `machine.parameters.yaml`                          |

In VS Code, this is the same file the run commands pass along.

## Values that can't be known yet

Some values only exist when the document runs. The hover says so instead of guessing.

| Expression                                                  | Why there is no value                                                    |
|-------------------------------------------------------------|--------------------------------------------------------------------------|
| `envvar()`, `reference()` and similar functions             | They need the computer the document runs on, or the result of a resource |
| `copyIndex()`                                               | It differs for every iteration of a copy loop                            |
| A parameter without a default and without a parameters file | It has no value until the document is run                                |

## Values that are never shown

The value of a `secureString` or `secureObject` parameter is never shown. Neither is anything that reads one, or anything written inside the definition of a secure parameter or output.

## Turning it off

The setting `hover.showValues` (`dsc.hover.showValues` in VS Code) turns the values off. The description of the function, parameter or variable stays.
