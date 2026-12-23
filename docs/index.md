---
template: home.html
hide:
  - navigation
  - toc
---

# DSC configuration documents in your editor

This documentation covers the VS Code extension **Desired State Configuration Completion** and the language server behind it. Both help you write [Microsoft DSC][01] configuration documents: they suggest resource types, properties and expressions from the resources on your computer, and report problems while you write.

The same pages are published as a website at [libredsc.github.io/dsc-vscode-completion][27].

## Start

- [Write your first document in VS Code][02] when you use VS Code.
- [Check your first document outside VS Code][03] when you use another editor or an AI agent.
- [Install the language server][06]
- [Change the settings][13]
- [Troubleshoot][14]

## Editors

In VS Code:

- [Run a document from VS Code][05]
- [Features in VS Code][15]
- [Commands in VS Code][16]

In another editor:

- [Use the language server with Neovim][07]
- [Use the language server with Helix][08]
- [Use the language server with Zed][09]
- [Use the language server with a JetBrains editor][10]

[Editors and agents][22] lists which of these were tried, and with which version.

## Agents

- [Use the language server with Claude Code][11]
- [Use the language server with GitHub Copilot CLI][12]
- [What AI agents use][25]

## Reference

- [Settings][17]
- [Language server features][18]
- [Command line][19]
- [Initialization options][20]
- [Notifications and commands][21]

## Concepts

- [How the language server works][04]
- [Which files the language server answers for][23]
- [The language server next to other language servers][24]
- [Expression values][26]

<!-- Link reference definitions -->
[01]: https://learn.microsoft.com/powershell/dsc/overview
[02]: tutorials/write-your-first-document-in-vs-code.md
[03]: tutorials/check-your-first-document.md
[04]: explanation/how-the-language-server-works.md
[05]: how-to/run-a-document-from-vs-code.md
[06]: how-to/install-the-language-server.md
[07]: how-to/use-with-neovim.md
[08]: how-to/use-with-helix.md
[09]: how-to/use-with-zed.md
[10]: how-to/use-with-jetbrains.md
[11]: how-to/use-with-claude-code.md
[12]: how-to/use-with-copilot-cli.md
[13]: how-to/change-the-settings.md
[14]: how-to/troubleshoot.md
[15]: reference/vs-code-features.md
[16]: reference/vs-code-commands.md
[17]: reference/settings.md
[18]: reference/language-server-features.md
[19]: reference/command-line.md
[20]: reference/initialization-options.md
[21]: reference/notifications-and-commands.md
[22]: reference/editors.md
[23]: explanation/which-files-it-answers-for.md
[24]: explanation/next-to-other-language-servers.md
[25]: explanation/what-agents-use.md
[26]: explanation/expression-values.md
[27]: https://libredsc.github.io/dsc-vscode-completion/
