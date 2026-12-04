#Requires -Version 7.0

<#
.SYNOPSIS
    Builds, tests and packages the DSC completion extension.

.DESCRIPTION
    Runs the same steps as CI: install dependencies, lint, type-check, run the
    unit tests and bundle the extension. With -Package the extension is packed
    into a .vsix in the output folder. With -Publish that .vsix is also
    published to the VS Code Marketplace.

.PARAMETER Clean
    Removes the build output and reinstalls all dependencies before building.

.PARAMETER SkipTest
    Skips linting, type-checking and the unit tests.

.PARAMETER Package
    Packs the extension into a .vsix file in the output folder.

.PARAMETER Publish
    Packs the extension and publishes the .vsix to the VS Code Marketplace.
    Requires a Marketplace token in the VSCE_PAT environment variable.

.PARAMETER OutputPath
    Folder that receives the .vsix file. Defaults to 'bin' in the repository root.

.EXAMPLE
    ./build.ps1

    Installs dependencies if needed, runs all checks and bundles the extension.

.EXAMPLE
    ./build.ps1 -Package

    Runs all checks and writes the .vsix to the bin folder.

.EXAMPLE
    ./build.ps1 -Clean -Publish

    Builds from a clean state and publishes the .vsix to the VS Code Marketplace.

.OUTPUTS
    System.IO.FileInfo. The .vsix file, when -Package or -Publish is used.
#>
[CmdletBinding()]
param(
    [switch]$Clean,
    [switch]$SkipTest,
    [switch]$Package,
    [switch]$Publish,
    [string]$OutputPath = (Join-Path $PSScriptRoot 'bin')
)

$ErrorActionPreference = 'Stop'

function Invoke-Step {
    param(
        [Parameter(Mandatory)][string]$Name,
        [Parameter(Mandatory)][scriptblock]$Action
    )

    Write-Host "==> $Name" -ForegroundColor Cyan
    $global:LASTEXITCODE = 0
    # Keep tool output on the host so the pipeline only carries the .vsix file.
    & $Action | Out-Host
    if ($LASTEXITCODE -ne 0) {
        throw "$Name failed with exit code $LASTEXITCODE."
    }
}

if ($Publish -and -not $env:VSCE_PAT) {
    throw 'Publishing requires a Marketplace token in the VSCE_PAT environment variable.'
}

Push-Location $PSScriptRoot
try {
    if ($Clean) {
        Invoke-Step 'Clean' {
            foreach ($path in (Join-Path $PSScriptRoot 'out'), $OutputPath) {
                if (Test-Path $path) {
                    Remove-Item $path -Recurse -Force
                }
            }
        }
    }

    if ($Clean -or -not (Test-Path 'node_modules')) {
        Invoke-Step 'Install dependencies' { npm ci }
    }

    if (-not $SkipTest) {
        Invoke-Step 'Lint' { npm run lint }
        Invoke-Step 'Type-check' { npm run typecheck }
        Invoke-Step 'Unit tests' { npm run test:unit }
    }

    if (-not ($Package -or $Publish)) {
        Invoke-Step 'Bundle' { npm run compile }
        return
    }

    $manifest = Get-Content 'package.json' -Raw | ConvertFrom-Json
    $vsix = Join-Path $OutputPath "$($manifest.name)-$($manifest.version).vsix"
    $null = New-Item $OutputPath -ItemType Directory -Force

    # Packaging runs the vscode:prepublish script, which creates the minified bundle.
    Invoke-Step 'Package' { npx --yes '@vscode/vsce' package --out $vsix }

    if ($Publish) {
        Invoke-Step 'Publish to VS Code Marketplace' {
            npx --yes '@vscode/vsce' publish --packagePath $vsix
        }
    }

    Get-Item $vsix
}
finally {
    Pop-Location
}
