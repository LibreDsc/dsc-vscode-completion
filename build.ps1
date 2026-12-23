#Requires -Version 7.0

<#
.SYNOPSIS
    Builds, tests and packages the DSC completion extension and its language server.

.DESCRIPTION
    Runs the same steps as CI: install dependencies, lint, type-check, run the
    unit tests with coverage and bundle the extension. The coverage report is
    written to the coverage folder. With -Package the extension is packed
    into a .vsix in the output folder, and the language server into the .tgz of
    its npm package (@libredsc/dsc-language-server). With -Publish the .vsix is
    also published to the VS Code Marketplace; the npm package is published by
    the release workflow.

    With -Version the script prepares a release instead of building: it sets
    the version in package.json, package-lock.json and server/package.json
    (the extension and the language server share one version) and moves the entries
    under [Unreleased] in CHANGELOG.md to a section for that version.
    With -ReleaseNotes it returns the CHANGELOG.md section of the current version.

.PARAMETER Clean
    Removes the build output and reinstalls all dependencies before building.

.PARAMETER SkipTest
    Skips linting, type-checking, the unit tests and the coverage check.

.PARAMETER Package
    Packs the extension into a .vsix file and the language server into a .tgz
    file, both in the output folder.

.PARAMETER Publish
    Packs the extension and publishes the .vsix to the VS Code Marketplace.
    Requires a Marketplace token in the VSCE_PAT environment variable.

.PARAMETER OutputPath
    Folder that receives the .vsix and .tgz files. Defaults to 'bin' in the repository root.

.PARAMETER Version
    Prepares a release with this version, for example 2026.2.0. Must be higher
    than the current version. Nothing is built, committed or tagged.

.PARAMETER ReleaseNotes
    Returns the CHANGELOG.md section that belongs to the version in package.json.

.EXAMPLE
    ./build.ps1

    Installs dependencies if needed, runs all checks and bundles the extension.

.EXAMPLE
    ./build.ps1 -Package

    Runs all checks and writes the .vsix and the .tgz to the bin folder.

.EXAMPLE
    ./build.ps1 -Clean -Publish

    Builds from a clean state and publishes the .vsix to the VS Code Marketplace.

.EXAMPLE
    ./build.ps1 -Version 2026.2.0

    Bumps the version and turns the [Unreleased] changelog entries into the
    2026.2.0 section, ready to be reviewed and committed.

.OUTPUTS
    System.IO.FileInfo. The .vsix file and the .tgz file, when -Package or -Publish is used.
    System.String. The release notes, when -ReleaseNotes is used.
#>
[CmdletBinding(DefaultParameterSetName = 'Build')]
param(
    [Parameter(ParameterSetName = 'Build')]
    [switch]$Clean,

    [Parameter(ParameterSetName = 'Build')]
    [switch]$SkipTest,

    [Parameter(ParameterSetName = 'Build')]
    [switch]$Package,

    [Parameter(ParameterSetName = 'Build')]
    [switch]$Publish,

    [Parameter(ParameterSetName = 'Build')]
    [string]$OutputPath = (Join-Path $PSScriptRoot 'bin'),

    [Parameter(ParameterSetName = 'Version', Mandatory)]
    [ValidatePattern('^\d+\.\d+\.\d+$', ErrorMessage = 'Use a version of the form major.minor.patch, for example 2026.2.0.')]
    [string]$Version,

    [Parameter(ParameterSetName = 'ReleaseNotes', Mandatory)]
    [switch]$ReleaseNotes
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

function Get-ChangelogSection {
    param(
        [Parameter(Mandatory)][string]$Content,
        [Parameter(Mandatory)][string]$Name
    )

    # Returns the text below the '## [Name]' heading, or nothing when there is no such heading.
    $pattern = "(?ms)^## \[$([regex]::Escape($Name))\][^\r\n]*\r?\n(?<body>.*?)(?=^## \[|\z)"
    $match = [regex]::Match($Content, $pattern)
    if ($match.Success) {
        $match.Groups['body'].Value.Trim()
    }
}

if ($Publish -and -not $env:VSCE_PAT) {
    throw 'Publishing requires a Marketplace token in the VSCE_PAT environment variable.'
}

Push-Location $PSScriptRoot
try {
    # A relative path counts from the repository root. The tools that get the path each have their own
    # idea of what it is relative to, and npx even reads 'folder/name.tgz' as a GitHub repository.
    $OutputPath = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputPath)

    $manifest = Get-Content 'package.json' -Raw | ConvertFrom-Json

    if ($ReleaseNotes) {
        $notes = Get-ChangelogSection (Get-Content 'CHANGELOG.md' -Raw) $manifest.version
        if (-not $notes) {
            throw "CHANGELOG.md has no entries for version $($manifest.version). Run './build.ps1 -Version $($manifest.version)' before releasing."
        }
        return $notes
    }

    if ($Version) {
        if ([version]$Version -le [version]$manifest.version) {
            throw "Version $Version is not higher than the current version $($manifest.version)."
        }

        $changelog = Get-Content 'CHANGELOG.md' -Raw
        if (-not (Get-ChangelogSection $changelog 'Unreleased')) {
            throw 'CHANGELOG.md has nothing under [Unreleased] to release.'
        }

        Invoke-Step 'Set version' { npm version $Version --no-git-tag-version }
        # The language server is published to npm with the version of the extension.
        Invoke-Step 'Set version of the language server' {
            Push-Location (Join-Path $PSScriptRoot 'server')
            try {
                npm version $Version --no-git-tag-version
            }
            finally {
                Pop-Location
            }
        }
        Invoke-Step 'Update changelog' {
            $newline = $changelog.Contains("`r`n") ? "`r`n" : "`n"
            $headings = "## [Unreleased]$newline$newline## [$Version] - $(Get-Date -Format 'yyyy-MM-dd')"
            $updated = ([regex]'(?m)^## \[Unreleased\][^\r\n]*').Replace($changelog, $headings, 1)
            Set-Content 'CHANGELOG.md' -Value $updated -NoNewline
        }

        Write-Host "Prepared release $Version. Review and commit the changes, then tag the merged commit with 'v$Version' to release."
        return
    }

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
        # Fails when the tests cover fewer lines of src than .c8rc.json asks for. That number is just
        # under what a run on Windows reaches, where the tests that need the stand-in for dsc are skipped.
        Invoke-Step 'Unit tests with coverage' { npm run test:coverage }
    }

    if (-not ($Package -or $Publish)) {
        Invoke-Step 'Bundle' { npm run compile }
        return
    }

    $vsix = Join-Path $OutputPath "$($manifest.name)-$($manifest.version).vsix"
    $null = New-Item $OutputPath -ItemType Directory -Force

    # Packaging runs the vscode:prepublish script, which creates the minified bundle.
    Invoke-Step 'Package' { npx --yes '@vscode/vsce@4' package --out $vsix }

    # The npm package takes the server bundle that was just built for the extension.
    $serverManifest = Get-Content (Join-Path 'server' 'package.json') -Raw | ConvertFrom-Json
    $tgz = Join-Path $OutputPath "$($serverManifest.name.TrimStart('@').Replace('/', '-'))-$($serverManifest.version).tgz"
    Invoke-Step 'Package the language server' {
        node scripts/prepare-server-package.js
        if ($LASTEXITCODE -eq 0) {
            npm pack ./server --pack-destination $OutputPath
        }
    }

    Write-Host '==> Check the language server package' -ForegroundColor Cyan
    # Installs the .tgz the way a user would and runs the command it provides.
    $reported = npx --yes --package $tgz dsc-language-server --version | Select-Object -Last 1
    if ($LASTEXITCODE -ne 0 -or "$reported".Trim() -ne $serverManifest.version) {
        throw "The command of $tgz answered '$reported' to --version; expected '$($serverManifest.version)'."
    }

    if ($Publish) {
        Invoke-Step 'Publish to VS Code Marketplace' {
            npx --yes '@vscode/vsce@4' publish --packagePath $vsix
        }
    }

    Get-Item $vsix, $tgz
}
finally {
    Pop-Location
}
