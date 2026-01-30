# Changelog

All notable changes to the DSC Configuration Completion extension will be documented in this file.

## [2026.1.0] - 2026-01-30

### Initial Release

#### Features

- **Resource Type Completion**: IntelliSense for DSC resource types with automatic snippet generation
  - Full property snippets with all available properties
  - Required-only property snippets for faster authoring
  - Smart detection of existing `name:` field to avoid duplicates
  - Tab stops for efficient navigation between properties
- **Property Completion**: Context-aware property suggestions with type information and descriptions
- **Value Completion**: Intelligent value suggestions for:
  - Enum properties with predefined allowed values
  - Boolean properties (true/false)
  - Type hints for strings, numbers, arrays, and objects
- **Resource Discovery**: Multiple discovery mechanisms
  - Model Context Protocol (MCP) integration for efficient resource discovery
  - Fallback to CLI-based discovery when MCP is unavailable
  - Persistent caching for fast activation
- **Schema Support**: Automatic fetching and caching of JSON schemas from DSC resources
- **Adapter Integration**: Support for adapter-provided resources
  - PowerShell DSC adapter
  - Windows PowerShell adapter
  - Generic adapter resource discovery
- **Smart YAML Support**: Proper indentation handling for both `type:` and `- type:` patterns

#### Commands

- **DSC: Clear Cache**: Command to clear the persistent cache and force rediscovery of resources

#### Performance

- Persistent cache stored at `%LocalAppData%\dsc\vscode-completion-cache.json` (Windows) or `~/.dsc/vscode-completion-cache.json` (Linux/macOS)
- Fast activation when cache is available (skips MCP connection on startup)
- Concurrent schema fetching with configurable limits
- File system watcher for automatic updates when resource manifests change
