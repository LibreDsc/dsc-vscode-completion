// Copyright (c) LibreDsc.
// Licensed under the MIT License.

/**
 * Shared types. This module has no dependency on the `vscode` API so that everything built on it
 * can be unit tested outside the extension host.
 */

export interface JsonSchema {
    $schema?: string;
    $id?: string;
    $ref?: string;
    $defs?: Record<string, JsonSchema>;
    definitions?: Record<string, JsonSchema>;
    type?: string | string[];
    title?: string;
    description?: string;
    markdownDescription?: string;
    properties?: Record<string, JsonSchema>;
    patternProperties?: Record<string, JsonSchema>;
    additionalProperties?: boolean | JsonSchema;
    required?: string[];
    items?: JsonSchema;
    prefixItems?: JsonSchema[];
    enum?: unknown[];
    const?: unknown;
    default?: unknown;
    examples?: unknown[];
    oneOf?: JsonSchema[];
    anyOf?: JsonSchema[];
    allOf?: JsonSchema[];
    readOnly?: boolean;
    writeOnly?: boolean;
    deprecated?: boolean;
    deprecationMessage?: string;
    [key: string]: unknown;
}

export interface PropertyInfo {
    name: string;
    type?: string;
    description?: string;
    required: boolean;
    enum?: (string | number | boolean)[];
    /** The (dereferenced) schema of the property, when it comes from a JSON schema. */
    schema?: JsonSchema;
    defaultValue?: unknown;
    deprecated?: boolean;
}

export type ResourceSource = 'manifest' | 'command' | 'adapter' | 'psadapter';

export type SchemaState = 'unknown' | 'loaded' | 'unavailable';

export interface ResourceInfo {
    type: string;
    /** The version dsc uses when a document asks for none: the newest one installed. */
    version?: string;
    /** Every installed version, newest first, when there is more than one. */
    versions?: string[];
    description?: string;
    kind?: string;
    author?: string;
    capabilities?: string[];
    requireAdapter?: string;
    deprecationMessage?: string;
    /** Directory that holds the resource manifest, as reported by dsc. */
    directory?: string;
    source: ResourceSource;
    schema?: JsonSchema;
    schemaState: SchemaState;
}

export interface DscFunction {
    name: string;
    description: string;
    syntax: string;
    constraints?: string;
    category: string[];
    minArgs: number;
    /** `Infinity` when the function accepts any number of arguments. */
    maxArgs: number;
    acceptedArgOrderedTypes?: string[][];
    remainingArgAcceptedTypes?: string[];
    returnTypes?: string[];
    /** True for functions declared in the document's own `functions` section. */
    userDefined?: boolean;
}

export type PathSegment = string | number;

/** A half-open range of UTF-16 offsets in a document. */
export interface OffsetRange {
    start: number;
    end: number;
}

/**
 * What the language features need to know about the machine. Implemented by the resource registry
 * in the extension and by simple fakes in the tests.
 */
export interface DscKnowledge {
    /** Schema for configuration documents (from dsc, or the bundled fallback). */
    getConfigSchema(): JsonSchema;
    /** Looks a resource up by type name, ignoring case like dsc does. */
    getResource(type: string): ResourceInfo | undefined;
    getResources(): ResourceInfo[];
    getAdapters(): ResourceInfo[];
    getFunctions(): DscFunction[];
    /** The version of dsc itself, such as `3.2.0`. Undefined when it isn't known. */
    getDscVersion(): string | undefined;
    /** False until the first discovery finished; unknown-resource diagnostics wait for this. */
    isReady(): boolean;
}

export function isResourceKind(kind: string | undefined): boolean {
    return !kind || kind.toLowerCase() === 'resource';
}

export function isAdapterKind(kind: string | undefined): boolean {
    return !!kind && kind.toLowerCase() === 'adapter';
}

/** Minimal logging surface, so that non-UI modules don't depend on `vscode`. */
export interface Log {
    trace(message: string): void;
    debug(message: string): void;
    info(message: string): void;
    warn(message: string): void;
    error(message: string, error?: unknown): void;
}

/** Token classification returned by `dsc server`'s `parse_expression` tool. */
export type ServerTokenKind =
    | 'bracket'
    | 'paren'
    | 'comma'
    | 'dot'
    | 'namespace'
    | 'function'
    | 'property'
    | 'string'
    | 'number'
    | 'boolean'
    | 'unknown';

export interface ServerExpressionToken extends OffsetRange {
    kind: ServerTokenKind;
    outer?: boolean;
    callName?: string;
    argIndex?: number;
}

export interface ServerParseError extends OffsetRange {
    message: string;
    code?: string | null;
}

export type ServerExpressionNode =
    | {
        kind: 'call';
        namespace?: string | null;
        name: string;
        nameSpan: OffsetRange;
        args: ServerExpressionNode[];
        start: number;
        end: number;
    }
    | {
        kind: 'memberAccess';
        target: ServerExpressionNode;
        member: string;
        memberSpan: OffsetRange;
        start: number;
        end: number;
    }
    | {
        kind: 'indexAccess';
        target: ServerExpressionNode;
        index: ServerExpressionNode;
        start: number;
        end: number;
    }
    | {
        kind: 'string';
        value: string;
        start: number;
        end: number;
    }
    | {
        kind: 'number';
        value: number;
        start: number;
        end: number;
    }
    | {
        kind: 'boolean';
        value: boolean;
        start: number;
        end: number;
    }
    | {
        kind: 'error';
        message?: string | null;
        start: number;
        end: number;
    };

/** Response entry returned by `dsc server`'s `parse_expression` tool. */
export interface ExpressionParseResult {
    isExpression: boolean;
    valid: boolean;
    tokens?: ServerExpressionToken[];
    ast?: ServerExpressionNode | null;
    errors: ServerParseError[];
}
