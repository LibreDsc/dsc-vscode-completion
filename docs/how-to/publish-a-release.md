# Publish a release

To release the VS Code extension and the language server, prepare the version with `build.ps1`, merge it and push a tag. The release workflow then publishes both with the same version: the extension to the VS Code Marketplace and the language server to npm.

This guide is for maintainers of the repository.

## Prerequisites

- PowerShell 7 and Node.js 22.
- Permission to push tags to the repository.
- The one-time setup of npm is done. See [Set up npm publishing](#set-up-npm-publishing).

## Prepare the version

1. Check that `CHANGELOG.md` has entries under `[Unreleased]`.
2. Set the version:

   ```powershell
   ./build.ps1 -Version 2026.9.0
   ```

   The script sets the version in `package.json`, `package-lock.json` and `server/package.json`, and moves the entries under `[Unreleased]` to a section for the version.

3. Review the changes, commit them and open a pull request.

## Check the packages

Build what the release will publish:

```powershell
./build.ps1 -Package
```

The script runs the checks and writes two files to `bin`:

| File                                            | What it is                                                      |
|-------------------------------------------------|-----------------------------------------------------------------|
| `dsc-vscode-completion-provider-<version>.vsix` | The VS Code extension, with its own copy of the language server |
| `libredsc-dsc-language-server-<version>.tgz`    | The npm package of the language server                          |

It also installs the `.tgz` the way a user would and checks that `dsc-language-server --version` answers with the version.

Both packages contain the file `THIRD-PARTY-NOTICES.txt` with the licenses of the packages in the bundles. The build writes it, and stops when a package has no license file.

## Release

1. Merge the pull request.
2. Tag the merged commit and push the tag:

   ```sh
   git tag v2026.9.0
   git push origin v2026.9.0
   ```

The workflow `.github/workflows/release.yml` starts on the tag. It:

1. Stops when the tag, `package.json` and `server/package.json` don't name the same version.
2. Builds, tests and packages.
3. Creates the GitHub release with the notes from the changelog, the `.vsix` and the `.tgz`.
4. Publishes the extension to the VS Code Marketplace.
5. Publishes the language server to npm, in a job of its own.

When only the npm job fails, the extension is already out. Fix the cause and select **Re-run failed jobs** on the run. A version that is already on npm is skipped with a warning.

## Verify

1. Check the version on npm:

   ```sh
   npm view @libredsc/dsc-language-server version
   ```

2. Check that the extension shows the new version on the [Marketplace][01].

## Set up npm publishing

The workflow publishes to npm with [trusted publishing][02]: npm accepts the identity of the workflow, and the repository holds no npm token. This is set up once, right before a release.

The setup takes two versions. The first is published by hand, because a trusted publisher can only be added to a package that exists. The second is published by the workflow, and has to follow within two days: a new trusted publisher that hasn't published anything by then expires.

1. Create the organization `libredsc` on npm when it doesn't exist. The package name `@libredsc/dsc-language-server` belongs to it.
2. Publish the version that is on `main` now by hand. Do this before you prepare the next version:

   ```powershell
   ./build.ps1 -Package
   npm login
   npm publish ./bin/libredsc-dsc-language-server-<version>.tgz --access public
   ```

3. On npmjs.com, open the settings of the package and add a trusted publisher for GitHub Actions:

   | Field                | Value                                 |
   |----------------------|---------------------------------------|
   | Organization or user | `LibreDsc`                            |
   | Repository           | `dsc-vscode-completion`               |
   | Workflow filename    | `release.yml`                         |
   | Allowed actions      | Include publishing with `npm publish` |

4. Within two days, [prepare the next version](#prepare-the-version) and [release](#release) it. Its version has to be higher than the one from step 2.
5. Check in the log of the npm job that the version was published. The warning that it is already on npm means the trusted publisher hasn't been used, and will still expire.

> [!IMPORTANT]
> Don't publish the version by hand that you are about to release. The workflow then finds it on npm and skips it, and the trusted publisher expires unused.

> [!NOTE]
> npm doesn't check the trusted publisher when you save it. A mistake shows up as the error `ENEEDAUTH` when the workflow publishes.

Trusted publishing needs npm 11.5.1 or later. The workflow installs npm 11 before it publishes, because Node.js 22 comes with an older one.

<!-- Link reference definitions -->
[01]: https://marketplace.visualstudio.com/items?itemName=LibreDsc.dsc-vscode-completion-provider
[02]: https://docs.npmjs.com/trusted-publishers
