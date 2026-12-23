// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import { DscFunction, DscKnowledge, JsonSchema, OffsetRange, PropertyInfo, ResourceInfo, isAdapterKind, isResourceKind } from '../types';
import { alternatives, extractProperties, getSubschema, getValueCompletions, listProperties, schemaTypes } from '../schemaUtils';
import { CursorContext, ExpressionContext, getCursorContext } from './context';
import { DocModel, InstanceInfo, ResolvedSchema, buildModel, instanceAtPath, instanceForPath, isInstanceScope, resolveSchema } from './docModel';
import { MEMBER_NAME } from './expressions';
import { referenceTargetOfFrame, referencedState } from './references';
import { getNode, mapKeys, toValue } from './yamlDoc';

export type CompletionKind = 'resource' | 'property' | 'value' | 'enum' | 'function' | 'reference' | 'snippet';

/** An editor-independent completion item. Offsets refer to the document text of the request. */
export interface CompletionSpec {
    label: string;
    kind: CompletionKind;
    detail?: string;
    /** Markdown. */
    documentation?: string;
    insertText: string;
    isSnippet?: boolean;
    filterText?: string;
    sortText?: string;
    replace: OffsetRange;
    deprecated?: boolean;
    preselect?: boolean;
    /** Open the suggestion list again after inserting (the inserted text ends where a value is expected). */
    retrigger?: boolean;
}

export interface CompletionRequest {
    text: string;
    offset: number;
    isJson: boolean;
    /** True when the user asked for suggestions, false when a typed character triggered them. */
    explicit: boolean;
    /** The character that triggered the request, when one did. */
    triggerCharacter?: string;
}

export const DEFAULT_SCHEMA_URI = 'https://aka.ms/dsc/schemas/v3/bundled/config/document.json';

// ----------------------------------------------------------------------------
// Text helpers
// ----------------------------------------------------------------------------

function snippetEscape(text: string): string {
    return text.replace(/[\\$}]/g, '\\$&');
}

function snippetChoice(index: number, values: string[]): string {
    return `\${${index}|${values.map(value => value.replace(/[\\$},|]/g, '\\$&')).join(',')}|}`;
}

/** Formats a value as a YAML scalar, quoting strings only when YAML would misread them. */
export function yamlScalar(value: unknown): string {
    if (typeof value !== 'string') {
        return value === undefined ? '' : JSON.stringify(value);
    }
    const needsQuotes =
        value === '' ||
        /^\s|\s$/.test(value) ||
        /^[-?:,[\]{}#&*!|>'"%@`]/.test(value) ||
        /:\s|\s#|:$/.test(value) ||
        /^(true|false|null|yes|no|on|off|~)$/i.test(value) ||
        /^[-+]?(\d|\.\d)/.test(value) ||
        /[\r\n\t]/.test(value);
    return needsQuotes ? JSON.stringify(value) : value;
}

function yamlKey(name: string): string {
    return /^[A-Za-z_$][\w$.\-/]*$/.test(name) ? name : JSON.stringify(name);
}

/** Formats a scalar for insertion at the cursor, honouring quotes the user already typed. */
function scalarText(ctx: CursorContext, value: unknown): string {
    if (ctx.quote === '"') {
        return JSON.stringify(String(value)).slice(1, -1);
    }
    if (ctx.quote === "'") {
        return String(value).replace(/'/g, "''");
    }
    return ctx.isJson ? JSON.stringify(value) : yamlScalar(value);
}

/** Indentation for lines a snippet adds below the current line, relative to that line. Whoever inserts the text adds the line's own indent. */
function childIndent(ctx: CursorContext, levels = 1): string {
    return ' '.repeat(Math.max(0, ctx.keyColumn - ctx.lineIndent) + 2 * levels);
}

function propertyDocumentation(prop: PropertyInfo): string | undefined {
    const parts: string[] = [];
    if (prop.required) {
        parts.push('**Required**');
    }
    const description = (prop.schema?.markdownDescription as string | undefined) || prop.description;
    if (description) {
        parts.push(description);
    }
    if (prop.enum && prop.enum.length > 0) {
        parts.push(`Allowed values: ${prop.enum.map(value => `\`${value}\``).join(', ')}`);
    }
    if (prop.defaultValue !== undefined) {
        parts.push(`Default: \`${JSON.stringify(prop.defaultValue)}\``);
    }
    return parts.length > 0 ? parts.join('\n\n') : undefined;
}

function nonNullTypes(schema: JsonSchema | undefined, root: JsonSchema): Set<string> {
    const types = schemaTypes(schema, root);
    types.delete('null');
    return types;
}

function onlyType(types: Set<string>, ...allowed: string[]): boolean {
    return types.size > 0 && [...types].every(type => allowed.includes(type));
}

// ----------------------------------------------------------------------------
// Entry point
// ----------------------------------------------------------------------------

export function getCompletions(request: CompletionRequest, knowledge: DscKnowledge): CompletionSpec[] {
    const ctx = getCursorContext(request.text, request.offset, request.isJson);
    if (!ctx) {
        return [];
    }
    // A trigger character should only open the list where it starts something: a space after
    // `key:` or `- `, punctuation inside an expression. Indenting a line or typing prose shouldn't.
    const trigger = request.triggerCharacter;
    if (trigger === ' ' && ctx.role === 'key' && !ctx.newItem) {
        return [];
    }
    if (trigger !== undefined && ['(', ',', "'", '.'].includes(trigger) && !ctx.expression) {
        return [];
    }
    if (trigger === '"' && ctx.role === 'key' && !ctx.isJson) {
        return [];
    }
    const model = buildModel(ctx.parsed, knowledge);

    const specs = computeCompletions(ctx, model, knowledge, request);
    if (ctx.needsLeadingSpace) {
        // `key:|` without a space: YAML needs one between the colon and the value.
        for (const spec of specs) {
            if (!spec.insertText.startsWith('\n')) {
                spec.insertText = ` ${spec.insertText}`;
            }
        }
    }
    return specs.sort((a, b) => {
        const left = a.sortText ?? a.label;
        const right = b.sortText ?? b.label;
        return left < right ? -1 : left > right ? 1 : 0;
    });
}

function computeCompletions(ctx: CursorContext, model: DocModel, knowledge: DscKnowledge, request: CompletionRequest): CompletionSpec[] {
    if (ctx.expression) {
        return expressionCompletions(ctx, model, knowledge);
    }

    const resolved = resolveSchema(model, knowledge, ctx.path);

    if (ctx.role === 'key') {
        // `- |` under a list of scalars (dependsOn, an array of strings) is a value, not a key.
        const types = nonNullTypes(resolved.schema, resolved.root);
        const scalarItem = typeof ctx.path[ctx.path.length - 1] === 'number' && types.size > 0 && !types.has('object') && !types.has('array');
        if (scalarItem && ctx.siblingKeys.length === 0) {
            return valueCompletions(ctx, model, knowledge, resolved, request.explicit);
        }
        return keyCompletions(ctx, model, resolved, request.text);
    }
    return valueCompletions(ctx, model, knowledge, resolved, request.explicit);
}

// ----------------------------------------------------------------------------
// Keys
// ----------------------------------------------------------------------------

interface ValueSnippet {
    text: string;
    isSnippet: boolean;
    retrigger: boolean;
}

function choiceValues(prop: PropertyInfo, root: JsonSchema): unknown[] | undefined {
    if (prop.enum && prop.enum.length > 0 && prop.enum.length <= 30) {
        return prop.enum;
    }
    const types = nonNullTypes(prop.schema, root);
    if (onlyType(types, 'boolean')) {
        return [true, false];
    }
    const examples = prop.schema?.examples;
    if (Array.isArray(examples) && examples.length > 0 && examples.length <= 5 && examples.every(example => typeof example === 'string')) {
        return examples;
    }
    return undefined;
}

function yamlValueSnippet(ctx: CursorContext, prop: PropertyInfo, root: JsonSchema, tabStop = 1): ValueSnippet {
    const choices = choiceValues(prop, root);
    if (choices) {
        return { text: snippetChoice(tabStop, choices.map(yamlScalar)), isSnippet: true, retrigger: false };
    }
    const types = nonNullTypes(prop.schema, root);
    if (onlyType(types, 'object')) {
        return { text: `\n${childIndent(ctx)}$0`, isSnippet: true, retrigger: true };
    }
    if (onlyType(types, 'array')) {
        return { text: `\n${childIndent(ctx)}- $0`, isSnippet: true, retrigger: true };
    }
    return { text: '', isSnippet: false, retrigger: false };
}

function jsonValueSnippet(prop: PropertyInfo, root: JsonSchema): ValueSnippet {
    const choices = choiceValues(prop, root);
    if (choices) {
        return { text: snippetChoice(1, choices.map(value => JSON.stringify(value))), isSnippet: true, retrigger: false };
    }
    const types = nonNullTypes(prop.schema, root);
    if (onlyType(types, 'object')) {
        return { text: '{$0}', isSnippet: true, retrigger: false };
    }
    if (onlyType(types, 'array')) {
        return { text: '[$0]', isSnippet: true, retrigger: false };
    }
    if (onlyType(types, 'string')) {
        return { text: '"$0"', isSnippet: true, retrigger: false };
    }
    return { text: '$0', isSnippet: true, retrigger: false };
}

const INSTANCE_KEY_ORDER = ['name', 'type', 'properties', 'dependsOn', 'condition', 'directives', 'copy', 'requireVersion', 'resources', 'metadata'];
const ROOT_KEY_ORDER = ['$schema', 'parameters', 'variables', 'resources', 'outputs', 'directives', 'functions', 'metadata', 'contentVersion'];

function keyCompletions(ctx: CursorContext, model: DocModel, resolved: ResolvedSchema, text: string): CompletionSpec[] {
    const items: CompletionSpec[] = [];
    const atRoot = ctx.path.length === 0;
    const last = ctx.path[ctx.path.length - 1];
    const atInstance = typeof last === 'number' && isInstanceScope(model, ctx.path.slice(0, -1));
    const present = new Set(ctx.siblingKeys.map(key => key.toLowerCase()));

    if (atRoot && !ctx.isJson && present.size === 0 && text.trim() === ctx.partial.trim()) {
        items.push({
            label: 'DSC configuration document',
            kind: 'snippet',
            detail: 'New Microsoft DSC configuration document',
            documentation: 'Inserts the `$schema` and a first resource instance.',
            insertText: `\\$schema: ${DEFAULT_SCHEMA_URI}\nresources:\n  - name: \${1:name}\n    type: $0`,
            isSnippet: true,
            filterText: `${ctx.partial} dsc schema resources`,
            sortText: '!0',
            replace: ctx.replace,
            retrigger: true,
        });
    }

    if (atInstance && !ctx.isJson && ctx.newItem && present.size === 0 && !ctx.hasColon) {
        items.push({
            label: 'resource instance',
            kind: 'snippet',
            detail: 'New resource instance',
            documentation: 'Inserts `name` and `type`, then lists the available resource types.',
            insertText: `name: \${1:name}\n${childIndent(ctx, 0)}type: $0`,
            isSnippet: true,
            sortText: '!0',
            replace: ctx.replace,
            retrigger: true,
        });
    }

    if (!resolved.schema) {
        return items;
    }

    const properties = listProperties(resolved.schema, resolved.root, {
        skipReadOnly: resolved.inProperties,
        skipDollar: resolved.inProperties,
    });
    const order = atInstance ? INSTANCE_KEY_ORDER : atRoot ? ROOT_KEY_ORDER : [];

    for (const prop of properties) {
        if (present.has(prop.name.toLowerCase())) {
            continue;
        }

        let insertText: string;
        let isSnippet = false;
        let retrigger = false;
        if (ctx.hasColon || (ctx.isJson && ctx.quote)) {
            insertText = ctx.isJson ? prop.name : yamlKey(prop.name);
        } else if (ctx.isJson) {
            const value = jsonValueSnippet(prop, resolved.root);
            insertText = `${snippetEscape(JSON.stringify(prop.name))}: ${value.text}`;
            isSnippet = true;
            retrigger = value.retrigger;
        } else {
            const value = yamlValueSnippet(ctx, prop, resolved.root);
            const key = yamlKey(prop.name);
            if (value.isSnippet) {
                insertText = `${snippetEscape(key)}:${value.text.startsWith('\n') ? '' : ' '}${value.text}`;
                isSnippet = true;
            } else {
                insertText = `${key}: `;
            }
            // After `type: ` of an instance the resource list is what the user wants next.
            retrigger = value.retrigger || (atInstance && prop.name === 'type') || (atRoot && prop.name === '$schema' && !value.isSnippet);
        }

        const rank = order.indexOf(prop.name);
        const group = prop.required ? '0' : '1';
        items.push({
            label: prop.name,
            kind: 'property',
            detail: prop.type || 'property',
            documentation: propertyDocumentation(prop),
            insertText,
            isSnippet,
            sortText: order.length > 0
                ? `${String(rank < 0 ? 99 : rank).padStart(2, '0')}_${prop.name}`
                // DSC's canonical properties (`_exist`, ...) follow the resource's own.
                : `${group}${prop.name.startsWith('_') ? '1' : '0'}_${prop.name}`,
            replace: ctx.replace,
            deprecated: prop.deprecated,
            retrigger,
        });
    }

    return items;
}

// ----------------------------------------------------------------------------
// Values
// ----------------------------------------------------------------------------

function valueCompletions(ctx: CursorContext, model: DocModel, knowledge: DscKnowledge, resolved: ResolvedSchema, explicit: boolean): CompletionSpec[] {
    const path = ctx.path;
    const last = path[path.length - 1];
    const parent = path[path.length - 2];
    const instance = resolved.instance ?? instanceForPath(model, path);
    const instancePathLength = instance?.path.length ?? -1;

    if (!resolved.inProperties && instancePathLength >= 0) {
        const rest = path.slice(instancePathLength);
        if (rest.length === 1 && last === 'type') {
            return resourceCompletions(ctx, instance!, knowledge);
        }
        if (rest.length === 2 && rest[0] === 'directives' && last === 'requireAdapter') {
            return adapterCompletions(ctx, instance!, knowledge);
        }
        if (rest.length === 2 && rest[0] === 'dependsOn' && typeof last === 'number') {
            return dependsOnCompletions(ctx, instance!, model);
        }
    }
    // `type:` of an item that is being typed in an instance list and isn't a mapping yet.
    if (last === 'type' && typeof parent === 'number' && isInstanceScope(model, path.slice(0, -2))) {
        return resourceCompletions(ctx, instance, knowledge);
    }

    const allowed = parameterDefaultCompletions(ctx, model, knowledge, resolved);
    if (allowed.length > 0) {
        return allowed;
    }

    if (!resolved.schema) {
        return [];
    }
    return schemaValueCompletions(ctx, resolved.schema, resolved.root, explicit);
}

/**
 * The values a parameter allows, for its `defaultValue`. The schema of a configuration document
 * can't name them: they are in the `allowedValues` of the parameter the default belongs to.
 */
function parameterDefaultCompletions(ctx: CursorContext, model: DocModel, knowledge: DscKnowledge, resolved: ResolvedSchema): CompletionSpec[] {
    const path = ctx.path;
    const [section, , key] = path.slice(-3);
    if (path.length < 3 || section !== 'parameters' || key !== 'defaultValue') {
        return [];
    }
    // Parameters are declared by the document, and by the document nested in a group.
    const owner = path.slice(0, -3);
    if (owner.length > 0) {
        const group = owner[owner.length - 1] === 'properties' ? instanceAtPath(model, owner.slice(0, -1)) : undefined;
        const kind = group?.type ? knowledge.getResource(group.type)?.kind : undefined;
        if (kind?.toLowerCase() !== 'group') {
            return [];
        }
    }
    const allowed = toValue(ctx.parsed, getNode(ctx.parsed, [...path.slice(0, -1), 'allowedValues']));
    if (!Array.isArray(allowed)) {
        return [];
    }
    const description = (resolved.schema?.markdownDescription as string | undefined) || resolved.schema?.description;
    // dsc compares allowed values with text and whole numbers only. `"1"` and `1` are two values.
    const values = allowed.filter((value, index): value is string | number =>
        (typeof value === 'string' || (typeof value === 'number' && Number.isInteger(value))) && allowed.indexOf(value) === index);
    const numbers = new Set(values.filter(value => typeof value === 'number').map(String));
    return values.map((value, index): CompletionSpec => {
        const item: CompletionSpec = {
            label: String(value),
            kind: 'enum',
            detail: 'allowed value',
            documentation: description,
            insertText: scalarText(ctx, value),
            // In the order the parameter lists them.
            sortText: String(index).padStart(4, '0'),
            replace: ctx.replace,
        };
        if (typeof value === 'number' && ctx.quote) {
            // Inside quotes it would become text. The quotes go, and are part of what was typed.
            item.insertText = String(value);
            item.replace = ctx.valueRange;
            item.filterText = `${ctx.quote}${value}`;
        } else if (typeof value === 'string' && numbers.has(value)) {
            // The list has this text as a number as well: show the text the way it is written.
            item.label = JSON.stringify(value);
            item.filterText = value;
        }
        return item;
    });
}

function schemaValueCompletions(ctx: CursorContext, schema: JsonSchema, root: JsonSchema, explicit: boolean): CompletionSpec[] {
    const items: CompletionSpec[] = [];
    const seen = new Set<string>();
    const description = (schema.markdownDescription as string | undefined) || schema.description;
    const add = (value: unknown, kind: CompletionKind, detail?: string, sortText?: string): void => {
        const label = typeof value === 'string' ? value : JSON.stringify(value);
        if (seen.has(label)) {
            return;
        }
        seen.add(label);
        items.push({
            label,
            kind,
            detail,
            documentation: description,
            insertText: scalarText(ctx, value),
            sortText,
            replace: ctx.replace,
        });
    };
    const placeholder = (label: string, detail: string, insertText: string): void => {
        items.push({ label, kind: 'value', detail, documentation: description, insertText, isSnippet: true, sortText: '9', replace: ctx.replace });
    };

    // Every value some branch of the schema names, whether or not the branches are exhaustive.
    const named: (string | number | boolean)[] = [];
    for (const candidate of alternatives(schema, root)) {
        const values = Array.isArray(candidate.enum) ? candidate.enum : candidate.const !== undefined ? [candidate.const] : [];
        for (const value of values) {
            if ((typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') && !named.includes(value)) {
                named.push(value);
            }
        }
    }
    const types = schemaTypes(schema, root);
    const property: PropertyInfo = {
        name: String(ctx.path[ctx.path.length - 1] ?? ''),
        type: types.size > 0 ? [...types].join(' | ') : undefined,
        required: false,
        enum: named.length > 0 ? named : undefined,
    };

    for (const completion of getValueCompletions(property)) {
        switch (completion.kind) {
            case 'enum':
                add(named.find(value => String(value) === completion.value) ?? completion.value, 'enum', undefined, '0');
                break;
            case 'boolean':
                add(completion.value === 'true', 'value', undefined, '1');
                break;
            case 'null':
                add(null, 'value', undefined, '4');
                break;
            case 'placeholder':
                // Placeholders are only useful when asked for and nothing is typed yet; popping them up
                // after every `key: `, or while a value is being typed, is noise.
                if (!explicit || ctx.quote || ctx.partial !== '') {
                    break;
                }
                if (completion.label === '<number>') {
                    placeholder(completion.label, 'Enter a numeric value', '${1:0}');
                } else if (completion.label === '<string>') {
                    placeholder(completion.label, 'Enter a string value', ctx.isJson ? '"${1:value}"' : '${1:value}');
                } else if (completion.label === '<array>') {
                    placeholder(completion.label, 'Enter array items', ctx.isJson ? '[$1]' : `\n${childIndent(ctx)}- $1`);
                } else if (completion.label === '<object>') {
                    const required = listProperties(schema, root).filter(prop => prop.required);
                    if (ctx.isJson) {
                        placeholder(completion.label, 'Enter object properties', '{$1}');
                    } else if (required.length > 0) {
                        const lines = required.map((prop, index) => `\n${childIndent(ctx)}${snippetEscape(yamlKey(prop.name))}: $${index + 1}`);
                        placeholder(completion.label, 'Insert the required properties', lines.join(''));
                    } else {
                        placeholder(completion.label, 'Enter object properties', `\n${childIndent(ctx)}$1`);
                    }
                }
                break;
        }
    }

    if (schema.default !== undefined && schema.default !== null && typeof schema.default !== 'object') {
        add(schema.default, 'value', 'default', '2');
    }
    if (Array.isArray(schema.examples)) {
        schema.examples.forEach(example => {
            if (example !== null && typeof example !== 'object') {
                add(example, 'value', 'example', '3');
            }
        });
    }

    return items;
}

// ----------------------------------------------------------------------------
// Resource types
// ----------------------------------------------------------------------------

export function resourceDocumentation(resource: ResourceInfo): string {
    const lines = [`**${resource.type}**`];
    if (resource.deprecationMessage) {
        lines.push(`*Deprecated:* ${resource.deprecationMessage}`);
    }
    if (resource.description) {
        lines.push(resource.description);
    }
    const facts: string[] = [];
    if (resource.kind && !isResourceKind(resource.kind)) {
        facts.push(`Kind: ${resource.kind}`);
    }
    if (resource.version) {
        facts.push(`Version: ${resource.version}`);
    }
    if (resource.requireAdapter) {
        facts.push(`Adapter: ${resource.requireAdapter}`);
    }
    if (resource.capabilities && resource.capabilities.length > 0) {
        facts.push(`Capabilities: ${resource.capabilities.join(', ')}`);
    }
    if (facts.length > 0) {
        lines.push(facts.map(fact => `- ${fact}`).join('\n'));
    }
    return lines.join('\n\n');
}

function resourceRank(resource: ResourceInfo): string {
    if (isAdapterKind(resource.kind)) {
        return '2';
    }
    return isResourceKind(resource.kind) ? '0' : '1';
}

function resourceCompletions(ctx: CursorContext, instance: InstanceInfo | undefined, knowledge: DscKnowledge): CompletionSpec[] {
    const items: CompletionSpec[] = [];
    const siblings = new Set((instance ? mapKeys(instance.map) : []).map(key => key.toLowerCase()));
    const plain = ctx.isJson || !!ctx.quote;
    const sibling = ' '.repeat(Math.max(0, ctx.keyColumn - ctx.lineIndent));

    for (const resource of knowledge.getResources()) {
        const base = {
            kind: 'resource' as const,
            detail: resource.description || (resource.requireAdapter ? `Adapted resource (${resource.requireAdapter})` : 'DSC resource'),
            documentation: resourceDocumentation(resource),
            replace: ctx.replace,
            deprecated: !!resource.deprecationMessage,
        };
        const rank = resourceRank(resource);

        if (plain) {
            items.push({ ...base, label: resource.type, insertText: scalarText(ctx, resource.type), sortText: `${rank}${resource.type}` });
            continue;
        }

        const properties = resource.schema ? extractProperties(resource.schema) : [];
        const build = (props: PropertyInfo[]): string => {
            let tabStop = 1;
            let text = snippetEscape(resource.type);
            if (!siblings.has('name')) {
                text += `\n${sibling}name: $${tabStop++}`;
            }
            if (!siblings.has('properties') && !siblings.has('resources')) {
                if (props.length > 0) {
                    text += `\n${sibling}properties:`;
                    for (const prop of props) {
                        const nested = prop.name === 'resources' && !isResourceKind(resource.kind);
                        if (nested) {
                            text += `\n${sibling}  resources:\n${sibling}    - name: $${tabStop++}\n${sibling}      type: $${tabStop++}`;
                            continue;
                        }
                        const choices = choiceValues(prop, resource.schema!);
                        const value = choices ? snippetChoice(tabStop++, choices.map(yamlScalar)) : `$${tabStop++}`;
                        text += `\n${sibling}  ${snippetEscape(yamlKey(prop.name))}: ${value}`;
                    }
                } else if (!resource.schema) {
                    text += `\n${sibling}properties:\n${sibling}  $${tabStop++}`;
                }
            }
            return `${text}$0`;
        };

        items.push({
            ...base,
            label: resource.type,
            insertText: build(properties),
            isSnippet: true,
            sortText: `${rank}${resource.type} 0`,
        });

        const required = properties.filter(prop => prop.required);
        if (required.length > 0 && required.length < properties.length && !siblings.has('properties')) {
            items.push({
                ...base,
                label: `${resource.type} [required only]`,
                detail: 'Insert with required properties only',
                insertText: build(required),
                isSnippet: true,
                filterText: resource.type,
                sortText: `${rank}${resource.type} 1`,
            });
        }
    }

    return items;
}

function adapterCompletions(ctx: CursorContext, instance: InstanceInfo, knowledge: DscKnowledge): CompletionSpec[] {
    const wanted = instance.type ? knowledge.getResource(instance.type)?.requireAdapter : undefined;
    return knowledge.getAdapters().map(adapter => {
        const isWanted = !!wanted && adapter.type.toLowerCase() === wanted.toLowerCase();
        return {
            label: adapter.type,
            kind: 'resource' as const,
            detail: isWanted ? `Adapter for ${instance.type}` : adapter.description || 'DSC adapter',
            documentation: resourceDocumentation(adapter),
            insertText: scalarText(ctx, adapter.type),
            sortText: `${isWanted ? '0' : '1'}${adapter.type}`,
            preselect: isWanted,
            deprecated: !!adapter.deprecationMessage,
            replace: ctx.replace,
        };
    });
}

function dependsOnCompletions(ctx: CursorContext, instance: InstanceInfo, model: DocModel): CompletionSpec[] {
    const items: CompletionSpec[] = [];
    const existing = getNode(ctx.parsed, [...instance.path, 'dependsOn']);
    const already = new Set(mapSequenceStrings(existing).map(value => value.replace(/\s+/g, '').toLowerCase()));

    for (const other of model.instances) {
        if (other === instance || !other.type || !other.name) {
            continue;
        }
        if (other.scopePath.join('/') !== instance.scopePath.join('/')) {
            continue;
        }
        const expression = `[resourceId('${other.type.replace(/'/g, "''")}', '${other.name.replace(/'/g, "''")}')]`;
        if (already.has(expression.replace(/\s+/g, '').toLowerCase())) {
            continue;
        }
        // Expressions start with `[`, which YAML reads as a flow sequence unless the string is quoted.
        const quoted = ctx.quote === "'" ? `'${expression.replace(/'/g, "''")}'` : JSON.stringify(expression);
        items.push({
            label: `resourceId('${other.type}', '${other.name}')`,
            kind: 'reference',
            detail: `Depend on ${other.name}`,
            documentation: `Process **${other.name}** (\`${other.type}\`) before this instance.`,
            insertText: quoted,
            filterText: `${ctx.quote}[resourceId ${other.type} ${other.name}`,
            replace: ctx.valueRange,
        });
    }
    return items;
}

function mapSequenceStrings(node: unknown): string[] {
    const items = (node as { items?: unknown[] } | null | undefined)?.items;
    if (!Array.isArray(items)) {
        return [];
    }
    return items
        .map(item => (item as { value?: unknown } | null)?.value)
        .filter((value): value is string => typeof value === 'string');
}

// ----------------------------------------------------------------------------
// Expressions
// ----------------------------------------------------------------------------

/** Functions whose first argument is a name the document itself defines. */
const NAME_ARGUMENT_FUNCTIONS = new Set(['parameters', 'variables', 'resourceId']);

export function allFunctions(model: DocModel, knowledge: DscKnowledge): DscFunction[] {
    return [...knowledge.getFunctions(), ...model.userFunctions];
}

export function functionDocumentation(fn: DscFunction): string {
    const lines = [`\`\`\`\n${fn.syntax}\n\`\`\``, fn.description];
    if (fn.constraints) {
        lines.push(`*${fn.constraints}*`);
    }
    const facts: string[] = [];
    if (fn.returnTypes && fn.returnTypes.length > 0) {
        facts.push(`Returns: ${fn.returnTypes.join(' | ')}`);
    }
    if (fn.category.length > 0) {
        facts.push(`Category: ${fn.category.join(', ')}`);
    }
    if (facts.length > 0) {
        lines.push(facts.join(' · '));
    }
    return lines.filter(line => !!line).join('\n\n');
}

/** The properties that can be read from `reference(resourceId(...)).`, from the schema of the referenced resource. */
function memberCompletions(expression: ExpressionContext, knowledge: DscKnowledge): CompletionSpec[] {
    const cursor = expression.cursor;
    const target = cursor.target ? referenceTargetOfFrame(cursor.target) : undefined;
    const state = target ? referencedState(knowledge, target.type) : undefined;
    if (!state) {
        return [];
    }
    const schema = getSubschema(state.schema, state.schema, cursor.memberPath ?? []);
    return listProperties(schema, state.schema)
        // Write-only properties never come back in the state; other names need the `['name']` form.
        .filter(prop => MEMBER_NAME.test(prop.name) && !prop.schema?.writeOnly)
        .map(prop => ({
            label: prop.name,
            kind: 'property' as const,
            detail: prop.type || 'property',
            documentation: propertyDocumentation({ ...prop, required: false }),
            insertText: prop.name,
            sortText: `${prop.name.startsWith('_') ? '1' : '0'}_${prop.name}`,
            replace: expression.replace,
            deprecated: prop.deprecated,
        }));
}

function expressionCompletions(ctx: CursorContext, model: DocModel, knowledge: DscKnowledge): CompletionSpec[] {
    const expression = ctx.expression!;
    const cursor = expression.cursor;
    const quote = ctx.quote === "'" ? "''" : "'";

    if (cursor.kind === 'function') {
        return allFunctions(model, knowledge).map(fn => {
            let insertText: string;
            let retrigger = false;
            if (expression.followedByParen) {
                insertText = fn.name;
            } else if (fn.maxArgs === 0) {
                insertText = `${fn.name}()`;
            } else if (NAME_ARGUMENT_FUNCTIONS.has(fn.name)) {
                insertText = `${fn.name}(${quote}$1${quote}${fn.name === 'resourceId' ? `, ${quote}$2${quote}` : ''})$0`;
                retrigger = true;
            } else {
                insertText = `${fn.name}($1)$0`;
            }
            return {
                label: fn.name,
                kind: 'function' as const,
                detail: fn.syntax,
                documentation: functionDocumentation(fn),
                insertText,
                isSnippet: !expression.followedByParen,
                sortText: `${fn.userDefined ? '0' : '1'}${fn.name}`,
                replace: expression.replace,
                retrigger,
            };
        });
    }

    if (cursor.kind === 'member') {
        return memberCompletions(expression, knowledge);
    }
    if (cursor.kind !== 'string') {
        return [];
    }
    const frame = cursor.callStack[cursor.callStack.length - 1];
    if (!frame) {
        return [];
    }
    const reference = (label: string, detail?: string, documentation?: string): CompletionSpec => ({
        label,
        kind: 'reference',
        detail,
        documentation,
        insertText: label,
        replace: expression.replace,
    });

    if (frame.name === 'parameters' && frame.argIndex === 0) {
        return [...model.parameters.values()].map(parameter => reference(
            parameter.name,
            parameter.type ? `parameter (${parameter.type})` : 'parameter',
            [parameter.description, parameter.hasDefault ? `Default: \`${JSON.stringify(parameter.defaultValue)}\`` : undefined]
                .filter(part => !!part).join('\n\n') || undefined,
        ));
    }
    if (frame.name === 'variables' && frame.argIndex === 0) {
        return [...model.variables.values()].map(variable => reference(
            variable.name,
            'variable',
            `Value: \`${JSON.stringify(variable.value)}\``,
        ));
    }
    if (frame.name === 'copyIndex' && frame.argIndex === 0) {
        return [...new Set(model.copyNames)].map(name => reference(name, 'copy loop'));
    }
    if (frame.name === 'resourceId') {
        if (frame.argIndex === 0) {
            const types = [...new Set(model.instances.map(instance => instance.type).filter((type): type is string => !!type))];
            return types.map(type => reference(type, 'resource type used in this document'));
        }
        if (frame.argIndex === 1) {
            const type = frame.stringArgs[0]?.toLowerCase();
            return model.instances
                .filter(instance => !!instance.name && (!type || instance.type?.toLowerCase() === type))
                .map(instance => reference(instance.name!, instance.type));
        }
    }
    return [];
}
