// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import { EXPRESSION_SECTIONS, isExpression, parseExpression } from './expressions';
import { ParsedDocument, findPair, isMap, isPair, isScalar, keyOf, scalarString, toValue, walk } from './yamlDoc';

const TYPES = ['string', 'secureString', 'int', 'bool', 'object', 'secureObject', 'array'] as const;
export type ParameterType = typeof TYPES[number];

/** A parameter of a document, with what dsc holds a value for it to. */
export interface ParameterSpec {
    name: string;
    /** The data type. A parameter without one that dsc knows is taken to be text. */
    type: ParameterType;
    description?: string;
    /** The only values dsc accepts. Kept for text and whole numbers, the types dsc allows them for. */
    allowedValues?: (string | number)[];
    minLength?: number;
    maxLength?: number;
    minValue?: number;
    maxValue?: number;
    /** The document gives the parameter a value of its own. */
    hasDefault: boolean;
}

/** What somebody typed for a parameter: the value it stands for, or what is wrong with it. */
export type ParameterInput = { value: unknown } | { error: string };

export function isSecure(spec: Pick<ParameterSpec, 'type'>): boolean {
    return spec.type === 'secureString' || spec.type === 'secureObject';
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function integer(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isSafeInteger(value) ? value : undefined;
}

/** The parameters a document declares, in the order it declares them. */
export function parameterSpecs(parsed: ParsedDocument): ParameterSpec[] {
    const section = findPair(parsed.doc.contents, 'parameters')?.value;
    const specs: ParameterSpec[] = [];
    for (const pair of isMap(section) ? section.items : []) {
        const name = isPair(pair) ? keyOf(pair) : undefined;
        if (name === undefined) {
            continue;
        }
        const definition = toValue(parsed, pair.value);
        const fields = isRecord(definition) ? definition : {};
        const type = TYPES.find(candidate => candidate === fields.type) ?? 'string';
        const allowed = Array.isArray(fields.allowedValues)
            ? fields.allowedValues.filter((value): value is string | number => typeof value === 'string' || integer(value) !== undefined)
            : [];
        specs.push({
            name,
            type,
            description: scalarString(findPair(pair.value, 'description')?.value),
            allowedValues: allowed.length > 0 && (type === 'string' || type === 'secureString' || type === 'int') ? allowed : undefined,
            minLength: integer(fields.minLength),
            maxLength: integer(fields.maxLength),
            minValue: integer(fields.minValue),
            maxValue: integer(fields.maxValue),
            // An empty `defaultValue:` is no default to dsc either.
            hasDefault: fields.defaultValue !== undefined && fields.defaultValue !== null,
        });
    }
    return specs;
}

/**
 * The names of the parameters that the expressions of a document read. Undefined when that can't
 * be told, because a name is worked out by an expression or an expression is still being typed.
 * User-defined functions are left out: `parameters()` there reads the arguments of the function.
 */
export function parametersRead(parsed: ParsedDocument): Set<string> | undefined {
    const names = new Set<string>();
    let unknown = false;
    walk(parsed, (node, path) => {
        const section = String(path[0]);
        if (!EXPRESSION_SECTIONS.has(section) || section === 'functions' || !isScalar(node) || !isExpression(node.value)) {
            return;
        }
        const expression = parseExpression(node.value as string);
        for (const call of expression.calls) {
            if (call.name !== 'parameters') {
                continue;
            }
            const name = call.args[0];
            if (name?.kind === 'string') {
                names.add(name.value);
            }
            if (name?.kind !== 'string' || expression.errors.length > 0) {
                unknown = true;
            }
        }
    });
    return unknown ? undefined : names;
}

/**
 * The parameters that a run of the document has no value for: read by an expression, without a
 * default, and not in `supplied`, the values of a parameters file. dsc stops at the first of them
 * with `Parameter '...' not found in context`.
 */
export function missingParameters(parsed: ParsedDocument, supplied: Record<string, unknown> = {}): ParameterSpec[] {
    const read = parametersRead(parsed);
    return parameterSpecs(parsed).filter(spec =>
        !spec.hasDefault
        && !Object.prototype.hasOwnProperty.call(supplied, spec.name)
        && (!read || read.has(spec.name)));
}

/** Length the way dsc counts it for `minLength` and `maxLength`: the bytes of the text in UTF-8. */
function textLength(text: string): number {
    let bytes = 0;
    for (const character of text) {
        const code = character.codePointAt(0) ?? 0;
        bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    }
    return bytes;
}

function lengthError(spec: ParameterSpec, length: number, unit: string): string | undefined {
    if (spec.minLength !== undefined && length < spec.minLength) {
        return `Enter at least ${spec.minLength} ${unit}${spec.minLength === 1 ? '' : 's'}.`;
    }
    if (spec.maxLength !== undefined && length > spec.maxLength) {
        return `Enter no more than ${spec.maxLength} ${unit}${spec.maxLength === 1 ? '' : 's'}.`;
    }
    return undefined;
}

function parseJson(text: string): unknown {
    try {
        return JSON.parse(text);
    } catch {
        return undefined;
    }
}

/**
 * Reads what was typed for a parameter as a value of its type, and checks it against what the
 * parameter allows, the way dsc does when it is given the value.
 */
export function readParameterInput(spec: ParameterSpec, text: string): ParameterInput {
    let value: unknown;
    let error: string | undefined;
    switch (spec.type) {
        case 'string':
        case 'secureString':
            value = text;
            error = lengthError(spec, textLength(text), 'character');
            break;
        case 'int': {
            const trimmed = text.trim();
            value = /^[+-]?\d+$/.test(trimmed) ? Number(trimmed) : undefined;
            if (integer(value) === undefined) {
                return { error: 'Enter a whole number.' };
            }
            const number = value as number;
            if (spec.minValue !== undefined && number < spec.minValue) {
                error = `Enter ${spec.minValue} or more.`;
            } else if (spec.maxValue !== undefined && number > spec.maxValue) {
                error = `Enter ${spec.maxValue} or less.`;
            }
            break;
        }
        case 'bool': {
            const answer = text.trim().toLowerCase();
            if (answer !== 'true' && answer !== 'false') {
                return { error: 'Enter true or false.' };
            }
            value = answer === 'true';
            break;
        }
        case 'array':
            value = parseJson(text);
            if (!Array.isArray(value)) {
                return { error: 'Enter a JSON array, such as ["a", "b"].' };
            }
            error = lengthError(spec, value.length, 'item');
            break;
        case 'object':
        case 'secureObject':
            value = parseJson(text);
            if (!isRecord(value)) {
                return { error: 'Enter a JSON object, such as {"key": "value"}.' };
            }
            break;
    }
    if (!error && spec.allowedValues && !spec.allowedValues.includes(value as string | number)) {
        error = `Enter one of: ${spec.allowedValues.join(', ')}.`;
    }
    return error ? { error } : { value };
}

function range(low: number | undefined, high: number | undefined, unit = ''): string {
    if (low !== undefined && high !== undefined) {
        return ` from ${low} to ${high}${unit}`;
    }
    return low !== undefined ? ` of ${low}${unit} or more` : high !== undefined ? ` of ${high}${unit} or less` : '';
}

/** Says in a few words what to enter for a parameter. */
export function describeExpectedInput(spec: ParameterSpec): string {
    switch (spec.type) {
        case 'string':
        case 'secureString':
            return `Text${range(spec.minLength, spec.maxLength, ' characters')}`;
        case 'int':
            return `A whole number${range(spec.minValue, spec.maxValue)}`;
        case 'bool':
            return 'true or false';
        case 'array':
            return `A JSON array${range(spec.minLength, spec.maxLength, ' items')}, such as ["a", "b"]`;
        case 'object':
        case 'secureObject':
            return 'A JSON object, such as {"key": "value"}';
    }
}

/**
 * The parameters the way dsc takes them with `--parameters`: `{"parameters": {"name": value}}`.
 * Newer versions of dsc also take every value wrapped as `{"value": ...}`, and read the input
 * that way when every entry looks like a wrapper. Values that all happen to be such objects are
 * therefore wrapped once more, so that they arrive as they are.
 */
export function parametersArgument(values: Record<string, unknown>): string {
    const entries = Object.entries(values);
    const ambiguous = entries.length > 0 && entries.every(([, value]) => isRecord(value) && 'value' in value);
    return JSON.stringify({ parameters: ambiguous ? Object.fromEntries(entries.map(([name, value]) => [name, { value }])) : values });
}

const HIDDEN = '***';

/** The values with those of secure parameters left out, for anything that is shown or logged. */
export function redactParameters(specs: ParameterSpec[], values: Record<string, unknown>): Record<string, unknown> {
    const secure = new Set(specs.filter(isSecure).map(spec => spec.name));
    return Object.fromEntries(Object.entries(values).map(([name, value]) => [name, secure.has(name) ? HIDDEN : value]));
}
