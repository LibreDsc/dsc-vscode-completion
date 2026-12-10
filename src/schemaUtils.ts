// Copyright (c) LibreDsc.
// Licensed under the MIT License.

// ============================================================================
// Schema Utilities - pure functions for reading JSON schemas
// ============================================================================

import { JsonSchema, PathSegment, PropertyInfo } from './types';

export type { JsonSchema, PropertyInfo } from './types';

const MAX_DEPTH = 12;

// ----------------------------------------------------------------------------
// $ref resolution
// ----------------------------------------------------------------------------

const idIndexCache = new WeakMap<object, Map<string, JsonSchema>>();

function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Indexes every subschema under `$defs`/`definitions` that declares an `$id`. */
function idIndex(root: JsonSchema): Map<string, JsonSchema> {
    let index = idIndexCache.get(root);
    if (index) {
        return index;
    }
    index = new Map<string, JsonSchema>();
    const visit = (schema: unknown, depth: number): void => {
        if (!isObject(schema) || depth > 6) {
            return;
        }
        if (typeof schema.$id === 'string') {
            index!.set(schema.$id, schema as JsonSchema);
        }
        for (const container of [schema.$defs, schema.definitions]) {
            if (isObject(container)) {
                for (const child of Object.values(container)) {
                    visit(child, depth + 1);
                }
            }
        }
    };
    visit(root, 0);
    idIndexCache.set(root, index);
    return index;
}

function urlPath(uri: string): string {
    const match = uri.match(/^[a-z][a-z0-9+.-]*:\/\/[^/]+(\/.*)$/i);
    return match ? match[1] : uri;
}

/**
 * Resolves a single `$ref` against the root schema. Supports JSON pointers (`#/$defs/Name`,
 * `#/definitions/Name`) and references to subschemas bundled under `$defs` with an `$id`.
 */
export function resolveRef(ref: string, root: JsonSchema): JsonSchema | undefined {
    if (ref === '#') {
        return root;
    }

    if (ref.startsWith('#/')) {
        let current: unknown = root;
        for (const rawSegment of ref.substring(2).split('/')) {
            let segment = rawSegment.replace(/~1/g, '/').replace(/~0/g, '~');
            if (segment.includes('%')) {
                try {
                    segment = decodeURIComponent(segment);
                } catch {
                    // Keep the raw segment when it isn't valid percent-encoding.
                }
            }
            if (current && typeof current === 'object' && segment in (current as Record<string, unknown>)) {
                current = (current as Record<string, unknown>)[segment];
            } else {
                return undefined;
            }
        }
        return isObject(current) ? (current as JsonSchema) : undefined;
    }

    // Bundled schemas reference each other by $id, either absolute or as a path on the same host.
    const [base, fragment] = ref.split('#');
    const index = idIndex(root);
    let target = index.get(base);
    if (!target) {
        const wanted = urlPath(base);
        for (const [id, schema] of index) {
            if (urlPath(id) === wanted) {
                target = schema;
                break;
            }
        }
    }
    if (target && fragment) {
        return resolveRef(`#${fragment}`, target) ?? resolveRef(`#${fragment}`, root);
    }
    return target;
}

/**
 * Follows the `$ref` chain of a single schema node, merging sibling keywords over the target like
 * the eager {@link resolveRefs} does. Children are left untouched, which keeps recursive schemas
 * (a resource instance that contains resource instances) safe to navigate.
 */
export function deref(schema: JsonSchema | undefined, root: JsonSchema): JsonSchema | undefined {
    let current = schema;
    for (let hop = 0; current && typeof current.$ref === 'string' && hop < MAX_DEPTH; hop++) {
        const target = resolveRef(current.$ref, root);
        if (!target) {
            return current;
        }
        const { $ref: _$ref, ...rest } = current;
        current = Object.keys(rest).length > 0 ? { ...target, ...rest } : target;
    }
    return current;
}

/**
 * Resolves $ref pointers within a JSON Schema.
 * Handles local refs like "#/$defs/SomeDef". A reference that is already being expanded higher up
 * is left in place so that recursive schemas terminate.
 */
export function resolveRefs(schema: JsonSchema, rootSchema?: JsonSchema): JsonSchema {
    return resolveRefsInner(schema, rootSchema || schema, []);
}

function resolveRefsInner(schema: JsonSchema, root: JsonSchema, active: string[]): JsonSchema {
    if (schema.$ref) {
        if (active.includes(schema.$ref) || active.length > MAX_DEPTH) {
            return schema;
        }
        const resolved = resolveRef(schema.$ref, root);
        if (resolved) {
            // Merge resolved schema with any sibling properties
            const { $ref: _$ref, ...rest } = schema;
            return { ...resolveRefsInner(resolved, root, [...active, schema.$ref]), ...rest };
        }
    }

    const result: JsonSchema = { ...schema };

    if (schema.properties) {
        result.properties = {};
        for (const [key, prop] of Object.entries(schema.properties)) {
            result.properties[key] = resolveRefsInner(prop, root, active);
        }
    }

    if (isObject(schema.items)) {
        result.items = resolveRefsInner(schema.items, root, active);
    }

    if (schema.oneOf) {
        result.oneOf = schema.oneOf.map(s => resolveRefsInner(s, root, active));
    }

    if (schema.anyOf) {
        result.anyOf = schema.anyOf.map(s => resolveRefsInner(s, root, active));
    }

    if (schema.allOf) {
        result.allOf = schema.allOf.map(s => resolveRefsInner(s, root, active));
    }

    return result;
}

// ----------------------------------------------------------------------------
// Navigation
// ----------------------------------------------------------------------------

/**
 * Flattens a schema into the list of schemas that can apply to a value: the schema itself plus
 * every `allOf`, `anyOf` and `oneOf` branch, dereferenced.
 */
export function alternatives(schema: JsonSchema | undefined, root: JsonSchema, depth = 0): JsonSchema[] {
    const resolved = deref(schema, root);
    if (!resolved) {
        return [];
    }
    const result: JsonSchema[] = [resolved];
    if (depth >= 4) {
        return result;
    }
    for (const keyword of ['allOf', 'anyOf', 'oneOf'] as const) {
        const branches = resolved[keyword];
        if (Array.isArray(branches)) {
            for (const branch of branches) {
                result.push(...alternatives(branch, root, depth + 1));
            }
        }
    }
    return result;
}

function propertySchemaIn(schema: JsonSchema, key: string): JsonSchema | undefined {
    if (schema.properties && Object.prototype.hasOwnProperty.call(schema.properties, key)) {
        return schema.properties[key];
    }
    if (schema.properties) {
        // DSC resource authors are not consistent about casing; be forgiving when navigating.
        const lower = key.toLowerCase();
        for (const [name, value] of Object.entries(schema.properties)) {
            if (name.toLowerCase() === lower) {
                return value;
            }
        }
    }
    if (schema.patternProperties) {
        for (const [pattern, value] of Object.entries(schema.patternProperties)) {
            try {
                if (new RegExp(pattern).test(key)) {
                    return value;
                }
            } catch {
                // Ignore patterns JavaScript can't compile.
            }
        }
    }
    if (isObject(schema.additionalProperties)) {
        return schema.additionalProperties as JsonSchema;
    }
    return undefined;
}

/** Schema of the property `key` of an object described by `schema`. */
export function getPropertySchema(schema: JsonSchema | undefined, root: JsonSchema, key: string): JsonSchema | undefined {
    for (const candidate of alternatives(schema, root)) {
        const found = propertySchemaIn(candidate, key);
        if (found) {
            return deref(found, root);
        }
    }
    return undefined;
}

/** True when the schema declares a property with exactly this name, or a pattern that matches it. */
export function hasExactProperty(schema: JsonSchema | undefined, root: JsonSchema, name: string): boolean {
    for (const candidate of alternatives(schema, root)) {
        if (candidate.properties && Object.prototype.hasOwnProperty.call(candidate.properties, name)) {
            return true;
        }
        if (candidate.patternProperties) {
            for (const pattern of Object.keys(candidate.patternProperties)) {
                try {
                    if (new RegExp(pattern).test(name)) {
                        return true;
                    }
                } catch {
                    return true;
                }
            }
        }
    }
    return false;
}

/** Schema of the items of an array described by `schema`. */
export function getItemSchema(schema: JsonSchema | undefined, root: JsonSchema, index = 0): JsonSchema | undefined {
    for (const candidate of alternatives(schema, root)) {
        if (Array.isArray(candidate.prefixItems) && candidate.prefixItems[index]) {
            return deref(candidate.prefixItems[index], root);
        }
        const items: unknown = candidate.items;
        if (Array.isArray(items)) {
            const item = items[index] ?? items[items.length - 1];
            if (isObject(item)) {
                return deref(item as JsonSchema, root);
            }
        } else if (isObject(items)) {
            return deref(items as JsonSchema, root);
        }
    }
    return undefined;
}

/** Walks `path` (property names and array indexes) down from `schema`. */
export function getSubschema(schema: JsonSchema | undefined, root: JsonSchema, path: PathSegment[]): JsonSchema | undefined {
    let current = deref(schema, root);
    for (const segment of path) {
        if (!current) {
            return undefined;
        }
        current = typeof segment === 'number'
            ? getItemSchema(current, root, segment)
            : getPropertySchema(current, root, segment);
    }
    return current;
}

/** The JSON types a value described by `schema` may have. Empty when the schema doesn't say. */
export function schemaTypes(schema: JsonSchema | undefined, root: JsonSchema): Set<string> {
    const types = new Set<string>();
    const resolved = deref(schema, root);
    if (!resolved) {
        return types;
    }
    const add = (candidate: JsonSchema): void => {
        if (Array.isArray(candidate.type)) {
            candidate.type.forEach(t => types.add(t));
        } else if (typeof candidate.type === 'string') {
            types.add(candidate.type);
        } else if (candidate.properties || candidate.additionalProperties || candidate.patternProperties) {
            types.add('object');
        } else if (candidate.items || candidate.prefixItems) {
            types.add('array');
        } else if (Array.isArray(candidate.enum)) {
            candidate.enum.forEach(value => types.add(jsonTypeOf(value)));
        } else if (candidate.const !== undefined) {
            types.add(jsonTypeOf(candidate.const));
        }
    };
    // `allOf` narrows rather than widens, so only the node itself and its anyOf/oneOf branches count.
    add(resolved);
    for (const keyword of ['anyOf', 'oneOf'] as const) {
        const branches = resolved[keyword];
        if (Array.isArray(branches)) {
            for (const branch of branches) {
                schemaTypes(branch, root).forEach(t => types.add(t));
            }
        }
    }
    return types;
}

export function jsonTypeOf(value: unknown): string {
    if (value === null) {
        return 'null';
    }
    if (Array.isArray(value)) {
        return 'array';
    }
    if (typeof value === 'number') {
        return Number.isInteger(value) ? 'integer' : 'number';
    }
    return typeof value;
}

/** Names of the properties that must be present (top level and every `allOf` member). */
export function requiredProperties(schema: JsonSchema | undefined, root: JsonSchema): string[] {
    const resolved = deref(schema, root);
    if (!resolved) {
        return [];
    }
    const required = new Set<string>(Array.isArray(resolved.required) ? resolved.required : []);
    if (Array.isArray(resolved.allOf)) {
        for (const member of resolved.allOf) {
            requiredProperties(member, root).forEach(name => required.add(name));
        }
    }
    return [...required];
}

/**
 * True when the schema is closed: it declares `additionalProperties: false` (or
 * `unevaluatedProperties: false`) and nothing else lets extra properties through.
 */
export function isClosedObject(schema: JsonSchema | undefined, root: JsonSchema): boolean {
    const resolved = deref(schema, root);
    if (!resolved) {
        return false;
    }
    const all = alternatives(resolved, root);
    const closed = all.some(candidate => candidate.additionalProperties === false || candidate.unevaluatedProperties === false);
    const open = all.some(candidate => isObject(candidate.additionalProperties) || candidate.additionalProperties === true);
    return closed && !open;
}

/** Human readable type of a schema: `string`, `string | null`, `array of string`, `enum`... */
export function describeType(schema: JsonSchema | undefined, root: JsonSchema, depth = 0): string | undefined {
    const resolved = deref(schema, root);
    if (!resolved) {
        return undefined;
    }
    if (resolved.type) {
        const types = Array.isArray(resolved.type) ? resolved.type : [resolved.type];
        return types
            .map(type => {
                if (type === 'array' && depth < 2) {
                    const item = describeType(getItemSchema(resolved, root), root, depth + 1);
                    return item ? `array of ${item}` : 'array';
                }
                return type;
            })
            .join(' | ');
    }
    if (Array.isArray(resolved.enum)) {
        return [...new Set(resolved.enum.map(jsonTypeOf))].join(' | ');
    }
    if (resolved.const !== undefined) {
        return jsonTypeOf(resolved.const);
    }
    if (depth < 2) {
        for (const keyword of ['oneOf', 'anyOf'] as const) {
            const branches = resolved[keyword];
            if (Array.isArray(branches)) {
                const parts = branches
                    .map(branch => describeType(branch, root, depth + 1))
                    .filter((part): part is string => !!part);
                if (parts.length > 0) {
                    return [...new Set(parts.join(' | ').split(' | '))].join(' | ');
                }
            }
        }
    }
    const types = schemaTypes(resolved, root);
    return types.size > 0 ? [...types].join(' | ') : undefined;
}

/**
 * The values a schema is restricted to, or undefined when it also accepts values that are not
 * enumerated (for example `anyOf: [{ enum: [...] }, { type: 'object' }]`).
 */
function enumeratedValues(schema: JsonSchema | undefined, root: JsonSchema, depth = 0): unknown[] | undefined {
    const resolved = deref(schema, root);
    if (!resolved || depth > 4) {
        return undefined;
    }
    if (Array.isArray(resolved.enum)) {
        return resolved.enum;
    }
    if (resolved.const !== undefined) {
        return [resolved.const];
    }
    for (const keyword of ['anyOf', 'oneOf'] as const) {
        const branches = resolved[keyword];
        if (Array.isArray(branches) && branches.length > 0) {
            const values: unknown[] = [];
            for (const branch of branches) {
                if (deref(branch, root)?.type === 'null') {
                    continue;
                }
                const branchValues = enumeratedValues(branch, root, depth + 1);
                if (!branchValues) {
                    return undefined;
                }
                values.push(...branchValues);
            }
            return values.length > 0 ? values : undefined;
        }
    }
    if (Array.isArray(resolved.allOf)) {
        for (const member of resolved.allOf) {
            const memberValues = enumeratedValues(member, root, depth + 1);
            if (memberValues) {
                return memberValues;
            }
        }
    }
    return undefined;
}

function primitiveEnum(schema: JsonSchema, root: JsonSchema): (string | number | boolean)[] | undefined {
    const values = enumeratedValues(schema, root);
    if (!values) {
        return undefined;
    }
    const primitives = values.filter((value): value is string | number | boolean =>
        typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean');
    return [...new Set(primitives)];
}

export interface ListPropertiesOptions {
    /** Skip properties marked `readOnly`. */
    skipReadOnly?: boolean;
    /** Skip properties whose name starts with `$` (like `$id`). */
    skipDollar?: boolean;
}

/**
 * Lists the properties an object described by `schema` can have, across `allOf`/`anyOf`/`oneOf`
 * branches, with their dereferenced schemas.
 */
export function listProperties(schema: JsonSchema | undefined, root: JsonSchema, options: ListPropertiesOptions = {}): PropertyInfo[] {
    const result = new Map<string, PropertyInfo>();
    const required = new Set(requiredProperties(schema, root));

    for (const candidate of alternatives(schema, root)) {
        if (!candidate.properties) {
            continue;
        }
        for (const [name, raw] of Object.entries(candidate.properties)) {
            if (result.has(name) || !isObject(raw)) {
                continue;
            }
            const prop = deref(raw, root) ?? raw;
            if ((options.skipReadOnly && prop.readOnly) || (options.skipDollar && name.startsWith('$'))) {
                continue;
            }
            result.set(name, {
                name,
                type: describeType(prop, root),
                description: prop.description || prop.markdownDescription || prop.title,
                required: required.has(name),
                enum: primitiveEnum(prop, root),
                schema: prop,
                defaultValue: prop.default,
                deprecated: prop.deprecated === true || typeof prop.deprecationMessage === 'string',
            });
        }
    }
    return [...result.values()];
}

/**
 * Extracts property information from a JSON Schema.
 * Handles various schema formats including:
 * - Simple type definitions
 * - Union types (type: ['string', 'null'])
 * - Enum values
 * - Required/optional properties
 * - $ref resolution
 * - readOnly properties (filtered out)
 * - $-prefixed properties (filtered out)
 */
export function extractProperties(schema: JsonSchema): PropertyInfo[] {
    return listProperties(schema, schema, { skipReadOnly: true, skipDollar: true });
}

/**
 * Formats the type field from a JSON Schema property.
 * Handles arrays of types (union types) and single types.
 */
export function formatType(prop: JsonSchema): string | undefined {
    if (!prop.type) {
        return undefined;
    }
    return Array.isArray(prop.type) ? prop.type.join(' | ') : prop.type;
}

/**
 * Checks if a type string includes a specific base type.
 * Handles union types like "boolean | null", "string | null", etc.
 */
export function typeIncludes(propType: string | undefined, baseType: string): boolean {
    if (!propType) {
        return false;
    }
    return propType === baseType || propType.includes(baseType);
}

/**
 * Gets value completions for a property based on its type.
 * Returns arrays of possible values for boolean, enum, null, etc.
 */
export interface ValueCompletion {
    value: string;
    kind: 'boolean' | 'null' | 'enum' | 'placeholder';
    label: string;
}

export function getValueCompletions(prop: PropertyInfo): ValueCompletion[] {
    const completions: ValueCompletion[] = [];
    const propType = prop.type || '';

    // Boolean completions
    if (typeIncludes(propType, 'boolean')) {
        completions.push({ value: 'true', kind: 'boolean', label: 'true' });
        completions.push({ value: 'false', kind: 'boolean', label: 'false' });
    }

    // Null completion
    if (typeIncludes(propType, 'null')) {
        completions.push({ value: 'null', kind: 'null', label: 'null' });
    }

    // Enum completions
    if (prop.enum) {
        for (const val of prop.enum) {
            completions.push({ value: String(val), kind: 'enum', label: String(val) });
        }
    }

    // Type-based placeholders
    if (typeIncludes(propType, 'integer') || typeIncludes(propType, 'number')) {
        completions.push({ value: '0', kind: 'placeholder', label: '<number>' });
    }

    if (typeIncludes(propType, 'string') && !prop.enum) {
        completions.push({ value: 'value', kind: 'placeholder', label: '<string>' });
    }

    if (typeIncludes(propType, 'array')) {
        completions.push({ value: '- item', kind: 'placeholder', label: '<array>' });
    }

    if (typeIncludes(propType, 'object')) {
        completions.push({ value: 'key: value', kind: 'placeholder', label: '<object>' });
    }

    return completions;
}

// ----------------------------------------------------------------------------
// Small helpers shared by completion and diagnostics
// ----------------------------------------------------------------------------

/** Levenshtein distance, capped for speed; used for "did you mean" suggestions. */
export function editDistance(a: string, b: string): number {
    if (a === b) {
        return 0;
    }
    const rows = a.length + 1;
    const cols = b.length + 1;
    let previous = Array.from({ length: cols }, (_, i) => i);
    for (let i = 1; i < rows; i++) {
        const current = [i];
        for (let j = 1; j < cols; j++) {
            const cost = a[i - 1] === b[j - 1] ? 0 : 1;
            current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost);
        }
        previous = current;
    }
    return previous[cols - 1];
}

/** The candidate closest to `value` (ignoring case), or undefined when nothing is reasonably close. */
export function closestMatch(value: string, candidates: string[]): string | undefined {
    const lower = value.toLowerCase();
    let best: string | undefined;
    let bestDistance = Infinity;
    for (const candidate of candidates) {
        const distance = editDistance(lower, candidate.toLowerCase());
        if (distance < bestDistance) {
            best = candidate;
            bestDistance = distance;
        }
    }
    const limit = Math.max(1, Math.floor(Math.max(value.length, best?.length ?? 0) / 3));
    return bestDistance <= limit ? best : undefined;
}
