// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import { DscKnowledge, ExpressionParseResult, JsonSchema, OffsetRange, PathSegment } from '../types';
import {
    alternatives, closestMatch, deref, getItemSchema, getPropertySchema, isClosedObject, jsonTypeOf, listProperties, requiredProperties, schemaTypes,
} from '../schemaUtils';
import { allFunctions, yamlScalar } from './completions';
import { DocModel, InstanceInfo, buildModel } from './docModel';
import { EXPRESSION_SECTIONS, fromServerAst, isExpression, parseExpression } from './expressions';
import {
    Node, Pair, ParsedDocument, YAMLMap, YAMLSeq, findPair, isMap, isPair, isScalar, isSeq, keyOf, rangeOf, valueOffsetMapper, walk,
} from './yamlDoc';
import type { Scalar } from 'yaml';

export type Severity = 'error' | 'warning' | 'information' | 'hint';

export interface TextEditSpec extends OffsetRange {
    newText: string;
}

export interface FixSpec {
    title: string;
    edits: TextEditSpec[];
}

export interface DiagnosticSpec extends OffsetRange {
    message: string;
    severity: Severity;
    /** Stable identifier of the check, shown next to the message. */
    code: string;
    fixes?: FixSpec[];
    /** Render as deprecated (struck through). */
    deprecated?: boolean;
}

interface Context {
    parsed: ParsedDocument;
    knowledge: DscKnowledge;
    model: DocModel;
    config: JsonSchema;
    instanceSchema: JsonSchema | undefined;
    instances: Map<string, InstanceInfo>;
    scopes: Set<string>;
    eol: string;
    parsedExpressions?: ReadonlyMap<string, ExpressionParseResult>;
    out: DiagnosticSpec[];
}

const pathKey = (path: PathSegment[]): string => JSON.stringify(path);

export function validate(
    parsed: ParsedDocument,
    knowledge: DscKnowledge,
    parsedExpressions?: ReadonlyMap<string, ExpressionParseResult>,
): DiagnosticSpec[] {
    const root = parsed.doc.contents;
    if (!isMap(root)) {
        return [];
    }
    const model = buildModel(parsed, knowledge);
    const config = knowledge.getConfigSchema();
    const ctx: Context = {
        parsed,
        knowledge,
        model,
        config,
        instanceSchema: getItemSchema(getPropertySchema(config, config, 'resources'), config),
        instances: new Map(model.instances.map(instance => [pathKey(instance.path), instance])),
        scopes: new Set([pathKey(['resources']), ...model.instances.map(instance => pathKey(instance.scopePath))]),
        eol: parsed.text.includes('\r\n') ? '\r\n' : '\n',
        parsedExpressions,
        out: [],
    };

    validateValue(ctx, root, config, config, [], { kind: 'document' });
    checkInstances(ctx);
    checkExpressions(ctx);

    ctx.out.sort((a, b) => a.start - b.start || a.end - b.end);
    return ctx.out;
}

// ----------------------------------------------------------------------------
// Schema-driven checks
// ----------------------------------------------------------------------------

type Where =
    | { kind: 'document' }
    | { kind: 'instance' }
    | { kind: 'section' }
    | { kind: 'resource'; type: string };

function firstLineRange(ctx: Context, node: Node): OffsetRange {
    const range = rangeOf(node) ?? { start: 0, end: 0 };
    const line = ctx.parsed.lines.positionAt(range.start).line;
    return { start: range.start, end: Math.max(range.start, Math.min(range.end, ctx.parsed.lines.lineEnd(line))) };
}

function hasExactProperty(schema: JsonSchema, root: JsonSchema, name: string): boolean {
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

function unknownKeyMessage(where: Where, name: string): string {
    switch (where.kind) {
        case 'document':
            return `'${name}' is not a top-level property of a configuration document.`;
        case 'instance':
            return `'${name}' is not a property of a resource instance.`;
        case 'resource':
            return `Property '${name}' is not defined by ${where.type}.`;
        default:
            return `Property '${name}' is not allowed here.`;
    }
}

function scalarReplacement(ctx: Context, value: unknown): string {
    return ctx.parsed.isJson ? JSON.stringify(value) : yamlScalar(value);
}

function validateValue(ctx: Context, node: unknown, schema: JsonSchema | undefined, root: JsonSchema, path: PathSegment[], where: Where): void {
    const resolved = deref(schema, root);
    if (!resolved || node === null || node === undefined) {
        return;
    }

    if (isScalar(node)) {
        checkScalar(ctx, node, resolved, root, path);
        return;
    }

    const types = schemaTypes(resolved, root);

    if (isMap(node)) {
        if (types.size > 0 && !types.has('object')) {
            ctx.out.push({
                ...firstLineRange(ctx, node),
                message: `Expected ${[...types].join(' | ')} but found an object.`,
                severity: 'warning',
                code: 'type',
            });
            return;
        }
        validateMap(ctx, node, resolved, root, path, where);
        return;
    }

    if (isSeq(node)) {
        if (unquotedExpression(ctx, node)) {
            // Reported once, as a missing pair of quotes, by the expression checks.
            return;
        }
        if (types.size > 0 && !types.has('array')) {
            ctx.out.push({
                ...firstLineRange(ctx, node),
                message: `Expected ${[...types].join(' | ')} but found an array.`,
                severity: 'warning',
                code: 'type',
            });
            return;
        }
        const instanceScope = ctx.scopes.has(pathKey(path));
        node.items.forEach((item, index) => {
            if (instanceScope) {
                validateValue(ctx, item, ctx.instanceSchema, ctx.config, [...path, index], { kind: 'instance' });
            } else {
                validateValue(ctx, item, getItemSchema(resolved, root, index), root, [...path, index], where.kind === 'resource' ? where : { kind: 'section' });
            }
        });
    }
}

function validateMap(ctx: Context, node: YAMLMap, schema: JsonSchema, root: JsonSchema, path: PathSegment[], where: Where): void {
    const closed = isClosedObject(schema, root);
    const known = listProperties(schema, root).map(prop => prop.name);
    const present = new Set<string>();
    const instance = ctx.instances.get(pathKey(path));

    for (const pair of node.items) {
        const name = isPair(pair) ? keyOf(pair) : undefined;
        if (name === undefined || name === '<<') {
            continue;
        }
        present.add(name);
        const keyRange = rangeOf(pair.key as Node) ?? firstLineRange(ctx, node);

        if (closed && !hasExactProperty(schema, root, name)) {
            const suggestion = closestMatch(name, known.filter(candidate => !present.has(candidate) || candidate.toLowerCase() === name.toLowerCase()));
            ctx.out.push({
                ...keyRange,
                message: unknownKeyMessage(where, name) + (suggestion ? ` Did you mean '${suggestion}'?` : ''),
                severity: 'warning',
                code: 'unknownProperty',
                fixes: suggestion
                    ? [{ title: `Change to '${suggestion}'`, edits: [{ ...keyRange, newText: ctx.parsed.isJson ? JSON.stringify(suggestion) : suggestion }] }]
                    : undefined,
            });
            continue;
        }

        const childPath = [...path, name];
        if (instance && name === 'properties') {
            const resource = instance.type && !isExpression(instance.type) ? ctx.knowledge.getResource(instance.type) : undefined;
            if (resource?.schema) {
                validateValue(ctx, pair.value, resource.schema, resource.schema, childPath, { kind: 'resource', type: resource.type });
            } else {
                // No schema for the resource itself, but instances nested in a group can still be checked.
                const nestedPath = [...childPath, 'resources'];
                const nested = findPair(pair.value, 'resources')?.value;
                if (isSeq(nested) && ctx.scopes.has(pathKey(nestedPath))) {
                    nested.items.forEach((item, index) => {
                        validateValue(ctx, item, ctx.instanceSchema, ctx.config, [...nestedPath, index], { kind: 'instance' });
                    });
                }
            }
            continue;
        }
        const childWhere: Where = where.kind === 'resource' ? where : { kind: 'section' };
        validateValue(ctx, pair.value, getPropertySchema(schema, root, name), root, childPath, childWhere);
    }

    // A required property that is present with the wrong casing is already reported as unknown, with a fix.
    const presentLower = new Set([...present].map(name => name.toLowerCase()));
    const missing = requiredProperties(schema, root).filter(name => !present.has(name) && !presentLower.has(name.toLowerCase()));
    if (missing.length === 0) {
        return;
    }

    const anchor = missingAnchor(ctx, node, path, instance);
    const structural = where.kind === 'document' || where.kind === 'instance';
    const list = missing.map(name => `'${name}'`).join(', ');
    ctx.out.push({
        ...anchor,
        message: where.kind === 'resource'
            ? `${where.type} requires the ${missing.length === 1 ? 'property' : 'properties'} ${list}.`
            : `Missing required ${missing.length === 1 ? 'property' : 'properties'} ${list}.`,
        severity: structural ? 'error' : 'warning',
        code: 'missingProperty',
        fixes: addPropertiesFix(ctx, node, missing, where.kind === 'document'),
    });
}

/** Where to report a problem that concerns a whole mapping: its key in the parent, or its first line. */
function missingAnchor(ctx: Context, node: YAMLMap, path: PathSegment[], instance: InstanceInfo | undefined): OffsetRange {
    if (instance) {
        const anchorNode = instance.typeNode ?? instance.nameNode;
        const range = anchorNode ? rangeOf(anchorNode) : undefined;
        if (range) {
            return range;
        }
    }
    const last = path[path.length - 1];
    if (typeof last === 'string') {
        let parent: unknown = ctx.parsed.doc.contents;
        for (const segment of path.slice(0, -1)) {
            parent = typeof segment === 'number'
                ? (isSeq(parent) ? parent.items[segment] : undefined)
                : findPair(parent, segment)?.value;
        }
        const keyRange = rangeOf(findPair(parent, last)?.key as Node | undefined);
        if (keyRange) {
            return keyRange;
        }
    }
    const first = node.items.find(isPair);
    return rangeOf(first?.key as Node | undefined) ?? firstLineRange(ctx, node);
}

/** Builds a fix that appends `name: ` lines to a block mapping. Flow mappings and JSON are left alone. */
function addPropertiesFix(ctx: Context, node: YAMLMap, names: string[], atStart: boolean): FixSpec[] | undefined {
    if (ctx.parsed.isJson || node.flow) {
        return undefined;
    }
    const pairs = node.items.filter(isPair);
    const firstKey = rangeOf(pairs[0]?.key as Node | undefined);
    if (!firstKey) {
        return undefined;
    }
    const lines = ctx.parsed.lines;
    const column = lines.positionAt(firstKey.start).character;
    const indent = ' '.repeat(column);
    const title = names.length === 1 ? `Add '${names[0]}'` : 'Add the missing required properties';
    const render = (name: string): string =>
        name === '$schema' ? `$schema: https://aka.ms/dsc/schemas/v3/bundled/config/document.json` : `${name}: `;

    if (atStart) {
        // Document-level keys read best at the top, `$schema` first.
        const text = names.map(name => `${render(name)}${ctx.eol}${indent}`).join('');
        return [{ title, edits: [{ start: firstKey.start, end: firstKey.start, newText: text }] }];
    }

    const lastPair = pairs[pairs.length - 1];
    const lastRange = rangeOf((lastPair.value ?? lastPair.key) as Node | undefined) ?? firstKey;
    const insertAt = lines.lineEnd(lines.positionAt(Math.max(lastRange.start, lastRange.end - 1)).line);
    const text = names.map(name => `${ctx.eol}${indent}${render(name)}`).join('');
    return [{ title, edits: [{ start: insertAt, end: insertAt, newText: text }] }];
}

function acceptsScalar(schema: JsonSchema | undefined, root: JsonSchema, value: unknown, depth = 0): boolean {
    const resolved = deref(schema, root);
    if (!resolved || depth > 4) {
        return true;
    }
    if (Array.isArray(resolved.enum) && !resolved.enum.includes(value)) {
        return false;
    }
    if (resolved.const !== undefined && resolved.const !== value) {
        return false;
    }
    if (resolved.type) {
        const types = Array.isArray(resolved.type) ? resolved.type : [resolved.type];
        if (!typeMatches(types, value)) {
            return false;
        }
    }
    for (const keyword of ['anyOf', 'oneOf'] as const) {
        const branches = resolved[keyword];
        if (Array.isArray(branches) && branches.length > 0 && !branches.some(branch => acceptsScalar(branch, root, value, depth + 1))) {
            return false;
        }
    }
    if (Array.isArray(resolved.allOf) && !resolved.allOf.every(member => acceptsScalar(member, root, value, depth + 1))) {
        return false;
    }
    return true;
}

function typeMatches(types: string[], value: unknown): boolean {
    const actual = jsonTypeOf(value);
    return types.includes(actual) || (actual === 'integer' && types.includes('number'));
}

function collectEnum(schema: JsonSchema, root: JsonSchema): unknown[] {
    const values: unknown[] = [];
    for (const candidate of alternatives(schema, root)) {
        if (Array.isArray(candidate.enum)) {
            values.push(...candidate.enum);
        } else if (candidate.const !== undefined) {
            values.push(candidate.const);
        }
    }
    return values;
}

function checkScalar(ctx: Context, node: Scalar, schema: JsonSchema, root: JsonSchema, path: PathSegment[]): void {
    const value = node.value;
    // An empty value is what a line looks like while it is being typed; expressions are checked separately.
    if (value === null || value === undefined || isExpression(value)) {
        return;
    }
    if (acceptsScalar(schema, root, value)) {
        return;
    }
    const range = rangeOf(node);
    if (!range) {
        return;
    }
    const name = String(path[path.length - 1] ?? 'value');
    const allowed = collectEnum(schema, root).filter(candidate => candidate !== null && typeof candidate !== 'object');
    const types = schemaTypes(schema, root);

    if (allowed.length > 0 && (types.size === 0 || typeMatches([...types], value) || typeof value === 'string')) {
        const suggestion = typeof value === 'string'
            ? closestMatch(value, allowed.filter((candidate): candidate is string => typeof candidate === 'string'))
            : undefined;
        const shown = allowed.slice(0, 12).map(candidate => `'${candidate}'`).join(', ') + (allowed.length > 12 ? ', …' : '');
        ctx.out.push({
            ...range,
            message: `'${value}' is not a valid value for '${name}'. Allowed values: ${shown}.`,
            severity: 'warning',
            code: 'enum',
            fixes: suggestion
                ? [{ title: `Change to '${suggestion}'`, edits: [{ ...range, newText: scalarReplacement(ctx, suggestion) }] }]
                : undefined,
        });
        return;
    }

    if (types.size > 0) {
        const actual = jsonTypeOf(value);
        const fixes: FixSpec[] = [];
        if (types.has('string') && typeof value !== 'string') {
            fixes.push({ title: 'Quote the value', edits: [{ ...range, newText: JSON.stringify(String(node.source ?? value)) }] });
        }
        ctx.out.push({
            ...range,
            message: `Expected ${[...types].join(' | ')} for '${name}' but found ${actual}.`,
            severity: 'warning',
            code: 'type',
            fixes: fixes.length > 0 ? fixes : undefined,
        });
    }
}

// ----------------------------------------------------------------------------
// Resource instances
// ----------------------------------------------------------------------------

function checkInstances(ctx: Context): void {
    const { knowledge, model } = ctx;
    const canJudgeTypes = knowledge.isReady() && knowledge.getResources().length > 0;
    const seen = new Map<string, InstanceInfo>();

    for (const instance of model.instances) {
        const typeRange = instance.typeNode ? rangeOf(instance.typeNode) : undefined;
        const literalType = instance.type && !isExpression(instance.type) ? instance.type : undefined;
        const resource = literalType ? knowledge.getResource(literalType) : undefined;

        if (literalType && typeRange && !resource && canJudgeTypes) {
            const suggestion = closestMatch(literalType, knowledge.getResources().map(candidate => candidate.type));
            ctx.out.push({
                ...typeRange,
                message: `Resource type '${literalType}' was not found by dsc on this machine.` + (suggestion ? ` Did you mean '${suggestion}'?` : ''),
                severity: 'warning',
                code: 'unknownResource',
                fixes: suggestion
                    ? [{ title: `Change to '${suggestion}'`, edits: [{ ...typeRange, newText: scalarReplacement(ctx, suggestion) }] }]
                    : undefined,
            });
        }

        if (resource?.deprecationMessage && typeRange) {
            ctx.out.push({
                ...typeRange,
                message: `${resource.type} is deprecated: ${resource.deprecationMessage}`,
                severity: 'hint',
                code: 'deprecatedResource',
                deprecated: true,
            });
        }

        // Required resource properties when the instance has no `properties` at all.
        if (resource?.schema && typeRange && !instance.propertiesPair) {
            const required = requiredProperties(resource.schema, resource.schema);
            if (required.length > 0) {
                ctx.out.push({
                    ...typeRange,
                    message: `${resource.type} requires the ${required.length === 1 ? 'property' : 'properties'} ${required.map(name => `'${name}'`).join(', ')}.`,
                    severity: 'warning',
                    code: 'missingProperty',
                    fixes: addPropertiesBlockFix(ctx, instance, required),
                });
            }
        }

        if (literalType && instance.name && !isExpression(instance.name)) {
            const key = `${pathKey(instance.scopePath)}\u0000${literalType.toLowerCase()}\u0000${instance.name}`;
            const first = seen.get(key);
            const nameRange = instance.nameNode ? rangeOf(instance.nameNode) : undefined;
            if (first && nameRange) {
                ctx.out.push({
                    ...nameRange,
                    message: `Resource named '${instance.name}' for type '${literalType}' is specified more than once in the configuration.`,
                    severity: 'warning',
                    code: 'duplicateInstance',
                });
            } else {
                seen.set(key, instance);
            }
        }
    }
}

function addPropertiesBlockFix(ctx: Context, instance: InstanceInfo, names: string[]): FixSpec[] | undefined {
    if (ctx.parsed.isJson || instance.map.flow) {
        return undefined;
    }
    const pairs = instance.map.items.filter(isPair);
    const firstKey = rangeOf(pairs[0]?.key as Node | undefined);
    if (!firstKey) {
        return undefined;
    }
    const lines = ctx.parsed.lines;
    const indent = ' '.repeat(lines.positionAt(firstKey.start).character);
    const lastPair: Pair<unknown, unknown> = pairs[pairs.length - 1];
    const lastRange = rangeOf((lastPair.value ?? lastPair.key) as Node | undefined) ?? firstKey;
    const insertAt = lines.lineEnd(lines.positionAt(Math.max(lastRange.start, lastRange.end - 1)).line);
    const text = `${ctx.eol}${indent}properties:` + names.map(name => `${ctx.eol}${indent}  ${name}: `).join('');
    return [{ title: 'Add the required properties', edits: [{ start: insertAt, end: insertAt, newText: text }] }];
}

// ----------------------------------------------------------------------------
// Expressions
// ----------------------------------------------------------------------------

/**
 * `key: [concat('a', 'b')]` without quotes is a YAML flow sequence, not a string, so dsc never
 * sees an expression. It is an easy mistake to make and a confusing one to debug.
 */
function unquotedExpression(ctx: Context, node: YAMLSeq): { range: OffsetRange; source: string } | undefined {
    if (ctx.parsed.isJson || !node.flow) {
        return undefined;
    }
    const range = rangeOf(node);
    if (!range) {
        return undefined;
    }
    const source = ctx.parsed.text.slice(range.start, range.end);
    if (!/^\[\s*[_a-zA-Z][\w.]*\s*\(/.test(source) || /[\r\n]/.test(source)) {
        return undefined;
    }
    return { range, source };
}

function checkUnquotedExpression(ctx: Context, node: YAMLSeq): void {
    const found = unquotedExpression(ctx, node);
    if (!found) {
        return;
    }
    const { range, source } = found;
    ctx.out.push({
        ...range,
        message: 'This looks like an expression, but without quotes YAML reads it as a list. Put the expression in double quotes.',
        severity: 'warning',
        code: 'unquotedExpression',
        fixes: [{ title: 'Quote the expression', edits: [{ ...range, newText: JSON.stringify(source) }] }],
    });
}

function checkExpressions(ctx: Context): void {
    const functions = allFunctions(ctx.model, ctx.knowledge);
    const byName = new Map(functions.map(fn => [fn.name, fn]));
    const builtinsKnown = ctx.knowledge.getFunctions().length > 0;

    walk(ctx.parsed, (node, path) => {
        if (!EXPRESSION_SECTIONS.has(String(path[0]))) {
            return;
        }
        if (isSeq(node)) {
            checkUnquotedExpression(ctx, node);
            return;
        }
        if (!isScalar(node) || !isExpression(node.value)) {
            return;
        }
        const nodeRange = rangeOf(node);
        if (!nodeRange) {
            return;
        }
        const value = node.value as string;
        const mapper = valueOffsetMapper(ctx.parsed, node);
        const toRange = (start: number, end: number): OffsetRange =>
            mapper ? { start: mapper(start), end: Math.max(mapper(start), mapper(end)) } : nodeRange;
        const report = (start: number, end: number, message: string, code: string, fixes?: FixSpec[]): void => {
            ctx.out.push({ ...toRange(start, end), message, severity: 'warning', code, fixes: mapper ? fixes : undefined });
        };

        const serverResult = ctx.parsedExpressions?.get(value);
        if (serverResult && !serverResult.isExpression) {
            return;
        }
        const expression = serverResult && serverResult.ast !== undefined
            ? fromServerAst(serverResult)
            : parseExpression(value);
        for (const error of expression.errors) {
            report(error.start, error.end, `Invalid expression: ${error.message}`, 'expression');
        }
        const complete = expression.errors.length === 0;
        // Inside user-defined functions `parameters()` refers to the function's own parameters.
        const checkReferences = path[0] !== 'functions';

        for (const call of expression.calls) {
            const fn = byName.get(call.name);
            const nameFix = (suggestion: string | undefined): FixSpec[] | undefined => suggestion
                ? [{ title: `Change to '${suggestion}'`, edits: [{ ...toRange(call.nameRange.start, call.nameRange.end), newText: suggestion }] }]
                : undefined;

            if (!fn) {
                const isUserCall = call.name.includes('.');
                if (isUserCall || builtinsKnown) {
                    const suggestion = closestMatch(call.name, functions.map(candidate => candidate.name));
                    report(
                        call.nameRange.start,
                        call.nameRange.end,
                        `Unknown ${isUserCall ? 'user-defined function' : 'function'} '${call.name}'.` + (suggestion ? ` Did you mean '${suggestion}'?` : ''),
                        'unknownFunction',
                        nameFix(suggestion),
                    );
                }
                continue;
            }

            if (complete && (call.args.length < fn.minArgs || call.args.length > fn.maxArgs)) {
                let expected: string;
                if (fn.maxArgs === 0) {
                    expected = 'no arguments';
                } else if (fn.minArgs === fn.maxArgs) {
                    expected = `${fn.minArgs} argument${fn.minArgs === 1 ? '' : 's'}`;
                } else if (!Number.isFinite(fn.maxArgs)) {
                    expected = `at least ${fn.minArgs} argument${fn.minArgs === 1 ? '' : 's'}`;
                } else {
                    expected = `${fn.minArgs} to ${fn.maxArgs} arguments`;
                }
                report(call.nameRange.start, call.nameRange.end, `'${call.name}' expects ${expected} but got ${call.args.length}.`, 'argumentCount');
            }

            if (!checkReferences) {
                continue;
            }
            const first = call.args[0];
            const second = call.args[1];
            const stringFix = (argument: OffsetRange, suggestion: string | undefined): FixSpec[] | undefined => suggestion
                ? [{ title: `Change to '${suggestion}'`, edits: [{ ...toRange(argument.start + 1, argument.end - 1), newText: suggestion }] }]
                : undefined;

            if (call.name === 'parameters' && first?.kind === 'string' && !ctx.model.parameters.has(first.value)) {
                const suggestion = closestMatch(first.value, [...ctx.model.parameters.keys()]);
                report(first.start, first.end, `Parameter '${first.value}' is not defined in this document.` + (suggestion ? ` Did you mean '${suggestion}'?` : ''), 'unknownParameter', stringFix(first, suggestion));
            } else if (call.name === 'variables' && first?.kind === 'string' && !ctx.model.variables.has(first.value)) {
                const suggestion = closestMatch(first.value, [...ctx.model.variables.keys()]);
                report(first.start, first.end, `Variable '${first.value}' is not defined in this document.` + (suggestion ? ` Did you mean '${suggestion}'?` : ''), 'unknownVariable', stringFix(first, suggestion));
            } else if (call.name === 'resourceId' && first?.kind === 'string' && second?.kind === 'string') {
                const type = first.value.toLowerCase();
                const sameType = ctx.model.instances.filter(instance => instance.type?.toLowerCase() === type);
                // Names produced by a copy loop or an expression can't be checked statically.
                const dynamic = ctx.model.instances.some(instance => isExpression(instance.name) || isExpression(instance.type));
                if (!dynamic && !sameType.some(instance => instance.name === second.value)) {
                    const suggestion = closestMatch(second.value, sameType.map(instance => instance.name).filter((name): name is string => !!name));
                    report(
                        call.start,
                        call.end,
                        `No resource instance named '${second.value}' of type '${first.value}' is defined in this document.`,
                        'unknownInstance',
                        stringFix(second, suggestion),
                    );
                }
            }
        }
    });
}
