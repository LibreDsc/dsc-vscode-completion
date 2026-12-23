// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import configSchema from '../src/data/configSchema.json';
import { bundledFunctions } from '../src/data/functions';
import { DscFunction, DscKnowledge, JsonSchema, ResourceInfo, isAdapterKind } from '../src/types';

export const registrySchema: JsonSchema = {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    title: 'Registry',
    type: 'object',
    required: ['keyPath'],
    additionalProperties: false,
    properties: {
        keyPath: { type: 'string', description: 'The path to the registry key.' },
        valueName: { type: ['string', 'null'], description: 'The name of the registry value.' },
        valueData: { anyOf: [{ $ref: '#/$defs/RegistryValueData' }, { type: 'null' }], description: 'The data of the registry value.' },
        _exist: { type: ['boolean', 'null'], description: 'Whether the key or value exists.', default: true },
        _metadata: { type: 'object', readOnly: true },
    },
    $defs: {
        RegistryValueData: {
            oneOf: [
                { type: 'string', enum: ['None'] },
                { type: 'object', properties: { String: { type: 'string' } }, required: ['String'], additionalProperties: false },
                { type: 'object', properties: { DWord: { type: 'integer' } }, required: ['DWord'], additionalProperties: false },
                { type: 'object', properties: { MultiString: { type: 'array', items: { type: 'string' } } }, required: ['MultiString'], additionalProperties: false },
            ],
        },
    },
};

export const serviceSchema: JsonSchema = {
    type: 'object',
    required: ['name'],
    additionalProperties: false,
    properties: {
        name: { type: 'string', description: 'The name of the service.' },
        startType: { type: 'string', enum: ['Automatic', 'Manual', 'Disabled'], description: 'How the service starts.' },
        status: { type: 'string', enum: ['Running', 'Stopped'] },
        delayed: { type: 'boolean' },
        retries: { type: 'integer' },
        dependencies: { type: 'array', items: { type: 'string' } },
        pid: { type: 'integer', readOnly: true },
    },
};

export const firewallSchema: JsonSchema = {
    type: 'object',
    additionalProperties: false,
    properties: {
        rules: {
            type: 'array',
            items: {
                type: 'object',
                required: ['name'],
                additionalProperties: false,
                properties: {
                    name: { type: 'string' },
                    direction: { type: 'string', enum: ['Inbound', 'Outbound'] },
                    enabled: { type: 'boolean' },
                },
            },
        },
    },
};

export function resource(type: string, extra: Partial<ResourceInfo> = {}): ResourceInfo {
    return {
        type,
        kind: 'resource',
        version: '1.0.0',
        source: 'manifest',
        schemaState: extra.schema ? 'loaded' : 'unknown',
        ...extra,
    };
}

export const defaultResources: ResourceInfo[] = [
    resource('Microsoft.Windows/Registry', {
        description: 'Manage Windows Registry keys and values',
        capabilities: ['get', 'set', 'delete'],
        schema: registrySchema,
    }),
    resource('Microsoft.Windows/Service', { description: 'Manage Windows services', schema: serviceSchema }),
    resource('Microsoft.Windows/FirewallRuleList', { schema: firewallSchema }),
    resource('Microsoft.DSC.Debug/Echo', {
        schema: { type: 'object', required: ['output'], properties: { output: { description: 'The value to echo.' } }, additionalProperties: false },
    }),
    resource('Microsoft.DSC/Group', { kind: 'group', description: 'A group of resources' }),
    resource('Microsoft.Adapter/PowerShell', { kind: 'adapter', description: 'PowerShell adapter' }),
    resource('Microsoft.DSC/PowerShell', { kind: 'adapter', deprecationMessage: 'Use Microsoft.Adapter/PowerShell instead.' }),
    resource('PSDesiredStateConfiguration/Environment', {
        source: 'adapter',
        requireAdapter: 'Microsoft.Adapter/PowerShell',
        schema: { type: 'object', properties: { Name: { type: 'string' }, Value: { type: 'string' } }, required: ['Name'] },
    }),
    resource('Old/Thing', { deprecationMessage: 'Use New/Thing instead.' }),
];

export interface KnowledgeOptions {
    resources?: ResourceInfo[];
    functions?: DscFunction[];
    dscVersion?: string;
    ready?: boolean;
}

export function knowledge(options: KnowledgeOptions = {}): DscKnowledge {
    const resources = options.resources ?? defaultResources;
    const functions = options.functions ?? bundledFunctions();
    return {
        getConfigSchema: () => configSchema as unknown as JsonSchema,
        getResource: type => resources.find(candidate => candidate.type.toLowerCase() === type.toLowerCase()),
        getResources: () => resources,
        getAdapters: () => resources.filter(candidate => isAdapterKind(candidate.kind)),
        getFunctions: () => functions,
        getDscVersion: () => options.dscVersion,
        isReady: () => options.ready ?? true,
    };
}

/** Splits text at the first `|` that marks the cursor. Use `¦` in the text for a literal pipe. */
export function cursor(marked: string): { text: string; offset: number } {
    const offset = marked.indexOf('|');
    if (offset < 0) {
        throw new Error('The text has no cursor marker');
    }
    const text = (marked.slice(0, offset) + marked.slice(offset + 1)).replace(/¦/g, '|');
    return { text, offset };
}

export function applyEdits(text: string, edits: { start: number; end: number; newText: string }[]): string {
    let result = text;
    for (const edit of [...edits].sort((a, b) => b.start - a.start)) {
        result = result.slice(0, edit.start) + edit.newText + result.slice(edit.end);
    }
    return result;
}

export const SCHEMA_LINE = '$schema: https://aka.ms/dsc/schemas/v3/bundled/config/document.json';
