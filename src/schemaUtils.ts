// ============================================================================
// Schema Utilities - Testable functions for schema parsing
// ============================================================================

export interface JsonSchema {
    $id?: string;
    $ref?: string;
    $defs?: Record<string, JsonSchema>;
    type?: string | string[];
    properties?: Record<string, JsonSchema>;
    items?: JsonSchema;
    required?: string[];
    enum?: (string | number | boolean)[];
    oneOf?: JsonSchema[];
    anyOf?: JsonSchema[];
    allOf?: JsonSchema[];
    description?: string;
    markdownDescription?: string;
    readOnly?: boolean;
    default?: unknown;
    [key: string]: unknown;
}

export interface PropertyInfo {
    name: string;
    type?: string;
    description?: string;
    required: boolean;
    enum?: (string | number | boolean)[];
}

/**
 * Resolves $ref pointers within a JSON Schema.
 * Handles local refs like "#/$defs/SomeDef"
 */
export function resolveRefs(schema: JsonSchema, rootSchema?: JsonSchema): JsonSchema {
    const root = rootSchema || schema;

    if (schema.$ref) {
        const resolved = resolveRef(schema.$ref, root);
        if (resolved) {
            // Merge resolved schema with any sibling properties
            const { $ref: _$ref, ...rest } = schema;
            return { ...resolveRefs(resolved, root), ...rest };
        }
    }

    const result: JsonSchema = { ...schema };

    if (schema.properties) {
        result.properties = {};
        for (const [key, prop] of Object.entries(schema.properties)) {
            result.properties[key] = resolveRefs(prop, root);
        }
    }

    if (schema.items) {
        result.items = resolveRefs(schema.items, root);
    }

    if (schema.oneOf) {
        result.oneOf = schema.oneOf.map(s => resolveRefs(s, root));
    }

    if (schema.anyOf) {
        result.anyOf = schema.anyOf.map(s => resolveRefs(s, root));
    }

    if (schema.allOf) {
        result.allOf = schema.allOf.map(s => resolveRefs(s, root));
    }

    return result;
}

function resolveRef(ref: string, root: JsonSchema): JsonSchema | undefined {
    // Handle local refs like "#/$defs/SomeDef"
    if (ref.startsWith('#/')) {
        const pointer = ref.substring(2).split('/');
        let current: unknown = root;

        for (const segment of pointer) {
            if (current && typeof current === 'object' && segment in current) {
                current = (current as Record<string, unknown>)[segment];
            } else {
                return undefined;
            }
        }

        return current as JsonSchema;
    }

    // External refs not supported
    return undefined;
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
    const properties: PropertyInfo[] = [];
    const required = new Set(schema.required || []);

    if (schema.properties) {
        for (const [name, prop] of Object.entries(schema.properties)) {
            // Skip read-only properties and $-prefixed properties (like $id)
            if (prop.readOnly || name.startsWith('$')) {
                continue;
            }

            properties.push({
                name,
                type: formatType(prop),
                description: prop.description || prop.markdownDescription,
                required: required.has(name),
                enum: prop.enum,
            });
        }
    }

    return properties;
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
