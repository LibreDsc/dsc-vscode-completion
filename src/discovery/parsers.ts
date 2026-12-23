// Copyright (c) LibreDsc.
// Licensed under the MIT License.

/**
 * Pure functions that turn what dsc prints into the extension's own types. Kept free of process
 * and `vscode` dependencies so they can be unit tested.
 */

import { compareVersions } from '../language/versions';
import { JsonSchema, ResourceInfo, isAdapterKind } from '../types';

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | undefined {
    return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/**
 * Parses the output of dsc list commands: one JSON object per line. Falls back to a single JSON
 * value (object or array) for versions or formats that print it that way.
 */
export function parseJsonLines(stdout: string): unknown[] {
    const trimmed = stdout.trim();
    if (!trimmed) {
        return [];
    }
    const results: unknown[] = [];
    let failed = false;
    for (const line of trimmed.split(/\r?\n/)) {
        const candidate = line.trim();
        if (!candidate) {
            continue;
        }
        try {
            results.push(JSON.parse(candidate));
        } catch {
            failed = true;
            break;
        }
    }
    if (!failed) {
        return results;
    }
    try {
        const whole = JSON.parse(trimmed);
        return Array.isArray(whole) ? whole : [whole];
    } catch {
        return results;
    }
}

/** Extracts the version from `dsc --version` output such as `dsc 3.2.0` or `dsc 3.4.0-preview.4`. */
export function parseVersion(stdout: string): string | undefined {
    const match = stdout.match(/(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/);
    return match ? match[1] : undefined;
}

/**
 * True when the help text of a dsc command lists `name` as a subcommand. Hidden subcommands are
 * not listed, which is the point: `dsc config resolve` was hidden, and did something else, before
 * it became the public command that works a document out without invoking resources.
 */
export function helpListsCommand(help: string, name: string): boolean {
    return help.split(/\r?\n/).some(line => {
        const words = line.trim().split(/\s+/);
        return /^\s+\S/.test(line) && words[0] === name && words.length > 1;
    });
}

/** The message of a line that dsc traced in plain text: the line without its timestamp and level. */
export function traceMessage(line: string): string {
    return line.trim().replace(/^\d{4}-\d{2}-\d{2}T\S+\s+/, '').replace(/^(ERROR|WARN|INFO|DEBUG|TRACE)\s+/, '');
}

/**
 * Whether the output of `whoami /groups` on Windows belongs to an elevated process, read from the
 * integrity level (`S-1-16-<level>`): high and above is elevated. The SID is the same in every
 * display language. Returns undefined when the output has no integrity level.
 */
export function elevatedFromGroups(output: string): boolean | undefined {
    const levels = [...output.matchAll(/\bS-1-16-(\d+)\b/g)].map(match => Number(match[1]));
    return levels.length > 0 ? levels.some(level => level >= 12288) : undefined;
}

function looksLikeSchema(value: unknown): value is JsonSchema {
    return isRecord(value) && ('properties' in value || 'type' in value || '$schema' in value || '$ref' in value || 'oneOf' in value || 'anyOf' in value || 'allOf' in value);
}

function schemaFrom(value: unknown): JsonSchema | undefined {
    if (!isRecord(value)) {
        return undefined;
    }
    if (looksLikeSchema(value.embedded)) {
        return value.embedded;
    }
    // `{ command: ... }` means the schema has to be asked for; anything else schema-shaped is the schema itself.
    if (!('command' in value) && !('embedded' in value) && looksLikeSchema(value)) {
        return value;
    }
    return undefined;
}

/** The JSON schema carried by an entry of `dsc resource list`, if it has one. */
export function extractSchema(raw: unknown): JsonSchema | undefined {
    if (!isRecord(raw)) {
        return undefined;
    }
    const manifest = isRecord(raw.manifest) ? raw.manifest : undefined;
    const adapted = isRecord(raw.adaptedManifest) ? raw.adaptedManifest : isRecord(raw.adapted_manifest) ? raw.adapted_manifest : undefined;
    return schemaFrom(raw.schema) ?? schemaFrom(manifest?.schema) ?? schemaFrom(adapted?.schema);
}

/** Builds a minimal schema from the property names an adapter reported. */
function schemaFromPropertyNames(names: unknown): JsonSchema | undefined {
    if (!Array.isArray(names) || names.length === 0) {
        return undefined;
    }
    const properties: Record<string, JsonSchema> = {};
    for (const name of names) {
        if (typeof name === 'string' && name.length > 0) {
            properties[name] = {};
        }
    }
    return Object.keys(properties).length > 0 ? { type: 'object', properties } : undefined;
}

/** Converts an entry of `dsc resource list --output-format json`. */
export function toResourceInfo(raw: unknown, fallbackAdapter?: string): ResourceInfo | undefined {
    if (!isRecord(raw) || typeof raw.type !== 'string' || raw.type.length === 0) {
        return undefined;
    }
    const requireAdapter = text(raw.requireAdapter) ?? text(raw.require_adapter) ?? fallbackAdapter;
    const schema = extractSchema(raw);
    const weakSchema = schema ? undefined : schemaFromPropertyNames(raw.properties);
    const capabilities = Array.isArray(raw.capabilities)
        ? raw.capabilities.filter((capability): capability is string => typeof capability === 'string')
        : undefined;

    return {
        type: raw.type,
        kind: text(raw.kind)?.toLowerCase(),
        version: text(raw.version),
        description: text(raw.description),
        author: text(raw.author),
        capabilities,
        requireAdapter,
        deprecationMessage: text(raw.deprecationMessage) ?? text(raw.deprecation_message),
        directory: text(raw.directory),
        source: requireAdapter ? 'adapter' : schema ? 'manifest' : 'command',
        schema: schema ?? weakSchema,
        // Property names alone are worth showing, but a real schema should still be looked for.
        schemaState: schema ? 'loaded' : 'unknown',
    };
}

/**
 * dsc lists every installed version of a resource. This keeps one entry per type: the newest,
 * which is the one dsc uses when a document asks for no version, with all versions noted on it.
 */
export function newestPerType(resources: ResourceInfo[]): ResourceInfo[] {
    const byType = new Map<string, ResourceInfo[]>();
    for (const resource of resources) {
        const key = resource.type.toLowerCase();
        byType.set(key, [...(byType.get(key) ?? []), resource]);
    }
    return [...byType.values()].map(group => {
        const sorted = [...group].sort((a, b) => compareVersions(b.version ?? '', a.version ?? ''));
        const versions = [...new Set(sorted.map(resource => resource.version).filter((version): version is string => !!version))];
        return versions.length > 1 ? { ...sorted[0], versions } : sorted[0];
    });
}

const POWERSHELL_TYPES: Record<string, JsonSchema> = {
    string: { type: 'string' },
    char: { type: 'string' },
    guid: { type: 'string' },
    datetime: { type: 'string' },
    bool: { type: 'boolean' },
    boolean: { type: 'boolean' },
    switch: { type: 'boolean' },
    switchparameter: { type: 'boolean' },
    byte: { type: 'integer' },
    sbyte: { type: 'integer' },
    int: { type: 'integer' },
    int16: { type: 'integer' },
    int32: { type: 'integer' },
    int64: { type: 'integer' },
    long: { type: 'integer' },
    uint16: { type: 'integer' },
    uint32: { type: 'integer' },
    uint64: { type: 'integer' },
    single: { type: 'number' },
    float: { type: 'number' },
    double: { type: 'number' },
    decimal: { type: 'number' },
    hashtable: { type: 'object' },
    pscredential: { type: 'object' },
};

/** Maps a PowerShell type name (`[string]`, `System.Int32`, `string[]`) to a JSON schema. */
export function powerShellTypeToSchema(typeName: unknown): JsonSchema {
    if (typeof typeName !== 'string' || typeName.length === 0) {
        return {};
    }
    let name = typeName.trim().replace(/^\[(.*)\]$/, '$1').trim();
    const isArray = /\[\]$/.test(name);
    if (isArray) {
        name = name.slice(0, -2);
    }
    const simple = name.replace(/^System\.(Management\.Automation\.)?/i, '').toLowerCase();
    const mapped = POWERSHELL_TYPES[simple];
    if (isArray) {
        return mapped ? { type: 'array', items: mapped } : { type: 'array', description: `PowerShell type: ${typeName}` };
    }
    return mapped ? { ...mapped } : { description: `PowerShell type: ${typeName}` };
}

/**
 * Reads the cache file the PowerShell adapters keep (PSAdapterCache.json and
 * WindowsPSAdapterCache.json). It lists every PSDSC resource with its properties, which makes it
 * a quick source of property names for adapted resources that don't ship a schema.
 */
export function psAdapterCacheToResources(content: unknown, adapterType: string | undefined): ResourceInfo[] {
    if (!isRecord(content) || !Array.isArray(content.ResourceCache)) {
        return [];
    }
    const resources: ResourceInfo[] = [];
    for (const entry of content.ResourceCache) {
        if (!isRecord(entry) || typeof entry.Type !== 'string') {
            continue;
        }
        const info = isRecord(entry.DscResourceInfo) ? entry.DscResourceInfo : {};
        const properties: Record<string, JsonSchema> = {};
        const required: string[] = [];
        for (const property of Array.isArray(info.Properties) ? info.Properties : []) {
            if (!isRecord(property) || typeof property.Name !== 'string') {
                continue;
            }
            properties[property.Name] = powerShellTypeToSchema(property.PropertyType);
            if (property.IsMandatory === true) {
                required.push(property.Name);
            }
        }
        const version = isRecord(info.Version)
            ? [info.Version.Major, info.Version.Minor, info.Version.Build].filter(part => typeof part === 'number' && part >= 0).join('.')
            : text(info.Version);
        resources.push({
            type: entry.Type,
            kind: 'resource',
            version: version || undefined,
            description: text(info.Description),
            requireAdapter: adapterType,
            source: 'psadapter',
            schema: Object.keys(properties).length > 0 ? { type: 'object', properties, required } : undefined,
            schemaState: 'unknown',
        });
    }
    return resources;
}

const LEGACY_ADAPTERS = new Set(['microsoft.dsc/powershell', 'microsoft.windows/windowspowershell']);

function adapterFamily(type: string): string {
    return type.slice(type.lastIndexOf('/') + 1).toLowerCase();
}

function isLegacyAdapter(adapter: ResourceInfo): boolean {
    return !!adapter.deprecationMessage || LEGACY_ADAPTERS.has(adapter.type.toLowerCase());
}

/**
 * Chooses which adapters to ask for their resources. `Microsoft.Adapter/PowerShell` and
 * `Microsoft.Adapter/WindowsPowerShell` replaced `Microsoft.DSC/PowerShell` and
 * `Microsoft.Windows/WindowsPowerShell`; when both generations are installed they list the same
 * resources, so only the current one is queried.
 */
export function adaptersToQuery(resources: ResourceInfo[]): ResourceInfo[] {
    const adapters = resources.filter(resource => isAdapterKind(resource.kind));
    const current = new Set(adapters.filter(adapter => !isLegacyAdapter(adapter)).map(adapter => adapterFamily(adapter.type)));
    return adapters.filter(adapter => !isLegacyAdapter(adapter) || !current.has(adapterFamily(adapter.type)));
}

/** The adapter that owns a PowerShell adapter cache file, preferring the current generation. */
export function adapterForPsCache(fileName: string, adapters: ResourceInfo[]): ResourceInfo | undefined {
    const family = /^windows/i.test(fileName) ? 'windowspowershell' : 'powershell';
    const candidates = adapters.filter(adapter => adapterFamily(adapter.type) === family);
    return candidates.find(adapter => !isLegacyAdapter(adapter)) ?? candidates[0];
}

/** Pulls the JSON payload out of an MCP tool result, which may be structured or text. */
export function mcpToolPayload(result: unknown): unknown {
    if (!isRecord(result)) {
        return undefined;
    }
    if (isRecord(result.structuredContent)) {
        return result.structuredContent;
    }
    if (Array.isArray(result.content)) {
        for (const item of result.content) {
            if (isRecord(item) && item.type === 'text' && typeof item.text === 'string') {
                try {
                    return JSON.parse(item.text);
                } catch {
                    // Not JSON; try the next content item.
                }
            }
        }
    }
    return undefined;
}

/**
 * The values in the content of a parameters file, by parameter name. The file is read the way dsc
 * reads it: when every entry is an object with a `value`, those are wrappers and the values are
 * inside; otherwise every entry is the value itself.
 */
export function parameterValues(content: unknown): Record<string, unknown> | undefined {
    const values = isRecord(content) ? content.parameters : undefined;
    if (!isRecord(values)) {
        return undefined;
    }
    const entries = Object.entries(values);
    const wrapped = entries.every(([, value]) => isRecord(value) && 'value' in value);
    return wrapped ? Object.fromEntries(entries.map(([name, value]) => [name, (value as Record<string, unknown>).value])) : values;
}

/**
 * Candidate parameter file names next to a configuration document, most specific first. A document
 * that is only known by its `$schema` has no `.dsc` in its name: `machine.yaml` goes with
 * `machine.parameters.yaml`.
 */
export function parameterFileCandidates(fileName: string): string[] {
    const match = fileName.match(/^(.*?)(\.dsc(?:\.config)?)?\.(?:ya?ml|jsonc?)$/i);
    if (!match) {
        return [];
    }
    const base = match[1];
    const stems = match[2]
        ? [`${base}.dsc.parameters`, `${base}.parameters`, `${base}.dsc.config.parameters`]
        : [`${base}.parameters`];
    const names: string[] = [];
    for (const stem of stems) {
        for (const extension of ['yaml', 'yml', 'json']) {
            names.push(`${stem}.${extension}`);
        }
    }
    return names;
}
