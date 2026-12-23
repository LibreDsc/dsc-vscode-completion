// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import { DscKnowledge, ExpressionParseResult, JsonSchema, OffsetRange, PathSegment } from '../types';
import {
    alternatives, closestMatch, deref, getItemSchema, getPropertySchema, hasExactProperty, isClosedObject, jsonTypeOf, listProperties, requiredProperties,
    schemaTypes,
} from '../schemaUtils';
import { allFunctions, yamlScalar } from './completions';
import { DocModel, InstanceInfo, buildModel, instanceForPath } from './docModel';
import { CallNode, EXPRESSION_SECTIONS, ParsedExpression, fromServerAst, isExpression, parseExpression } from './expressions';
import { IncludeFileChecker, IncludePathIssue, collectIncludePaths } from './includePaths';
import { ResourceRef, acceptedKinds, argumentKinds, referenceTarget, referencedState, resolveAccessors, resourceIdOf } from './references';
import { SecurityHost, securityMismatch, securityRemedy, unmetSecurityRequirements } from './securityContext';
import { unmetVersionMessage, versionRequirements } from './versionRequirements';
import {
    AliasLink, Node, Pair, ParsedDocument, YAMLMap, YAMLSeq, aliasLinks, findPair, isAlias, isMap, isPair, isScalar, isSeq, keyOf, rangeOf,
    valueOffsetMapper, walk,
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
    /** Render as not needed (faded). */
    unnecessary?: boolean;
}

/** The parameters or variables that expressions read. */
interface Usage {
    names: Set<string>;
    /** Some name is worked out by an expression, or still being typed, so any of them could be read. */
    computed: boolean;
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
    /** The written-out `dependsOn` entries of the instances looked at so far. */
    dependencies: Map<InstanceInfo, ResourceRef[]>;
    /** What the expressions looked at so far read. */
    usage: Record<'parameters' | 'variables', Usage>;
    /** The aliases of the document, looked up the first time a fix needs them. */
    aliases?: AliasLink[];
    out: DiagnosticSpec[];
}

export type { IncludeFileChecker } from './includePaths';

const pathKey = (path: PathSegment[]): string => JSON.stringify(path);

/**
 * @param host How VS Code is running. When given, a security context the document requires and
 * VS Code doesn't run in is reported.
 */
export function validate(
    parsed: ParsedDocument,
    knowledge: DscKnowledge,
    parsedExpressions?: ReadonlyMap<string, ExpressionParseResult>,
    includeChecker?: IncludeFileChecker,
    host?: SecurityHost,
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
        dependencies: new Map(),
        usage: { parameters: { names: new Set(), computed: false }, variables: { names: new Set(), computed: false } },
        out: [],
    };

    validateValue(ctx, root, config, config, [], { kind: 'document' });
    checkInstances(ctx);
    checkConditions(ctx);
    checkIncludePaths(ctx, includeChecker);
    checkExpressions(ctx);
    checkUnused(ctx);
    checkVersionRequirements(ctx);
    if (host) {
        checkSecurityContext(ctx, host);
    }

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
            // In quotes a condition of `true` is text, and dsc skips an item with text for a condition.
            const expression = typeof value === 'boolean' && isConditionPath(ctx, path) ? conditionFix(ctx, range, value) : undefined;
            fixes.push(expression ?? { title: 'Quote the value', edits: [{ ...range, newText: JSON.stringify(String(node.source ?? value)) }] });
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
// Conditions
// ----------------------------------------------------------------------------

/** Whether `path` leads to the `condition` of a resource instance or of an output. */
function isConditionPath(ctx: Context, path: PathSegment[]): boolean {
    if (path[path.length - 1] !== 'condition') {
        return false;
    }
    const owner = path.slice(0, -1);
    return ctx.instances.has(pathKey(owner)) || (owner.length === 2 && owner[0] === 'outputs');
}

/** The expression that a condition which reads `true` or `false` was meant to be. */
function conditionExpression(value: unknown): string | undefined {
    const text = String(value).trim().toLowerCase();
    return text === 'true' || text === 'false' ? `[${text}()]` : undefined;
}

function conditionFix(ctx: Context, range: OffsetRange, value: unknown): FixSpec | undefined {
    const expression = conditionExpression(value);
    return expression
        ? { title: `Change to ${JSON.stringify(expression)}`, edits: [{ ...range, newText: scalarReplacement(ctx, expression) }] }
        : undefined;
}

/**
 * dsc handles an instance, and returns an output, only when its condition works out to the boolean
 * `true`. Text that is not an expression stays text, so the item is skipped on every run, and dsc
 * says so nowhere but in its trace at the info level.
 */
function checkConditions(ctx: Context): void {
    const check = (owner: unknown, consequence: string): void => {
        const node = findPair(owner, 'condition')?.value;
        const range = isScalar(node) ? rangeOf(node) : undefined;
        // Anything but text is a matter of type, which the schema check reports.
        if (!isScalar(node) || !range || typeof node.value !== 'string' || isExpression(node.value)) {
            return;
        }
        const fix = conditionFix(ctx, range, node.value);
        ctx.out.push({
            ...range,
            message: `This condition is text, not an expression, so dsc ${consequence}. Write it as an expression in square brackets.`,
            severity: 'warning',
            code: 'conditionNotExpression',
            fixes: fix ? [fix] : undefined,
        });
    };

    for (const instance of ctx.model.instances) {
        check(instance.map, 'always skips this instance');
    }
    const outputs = findPair(ctx.parsed.doc.contents, 'outputs')?.value;
    for (const pair of isMap(outputs) ? outputs.items : []) {
        if (isPair(pair)) {
            check(pair.value, 'never returns this output');
        }
    }
}

// ----------------------------------------------------------------------------
// Security context
// ----------------------------------------------------------------------------

/**
 * Marks a required security context that VS Code doesn't run in. The document is fine as it is,
 * so this is a note and not a warning: it only says that running it from here will not work.
 */
function checkSecurityContext(ctx: Context, host: SecurityHost): void {
    for (const requirement of unmetSecurityRequirements(ctx.parsed, ctx.model, host)) {
        const subject = requirement.instance ? 'This instance' : 'This document';
        ctx.out.push({
            ...requirement.range,
            message: `${securityMismatch(subject, requirement.required, host)} ${securityRemedy(requirement.required, host)} to run it from here.`,
            severity: 'information',
            code: 'securityContext',
        });
    }
}

// ----------------------------------------------------------------------------
// Version requirements
// ----------------------------------------------------------------------------

/**
 * Marks a required version of dsc, or of a resource, that this computer doesn't have. dsc refuses
 * to run such a document here. It may well be written to run somewhere else, so this is a warning.
 */
function checkVersionRequirements(ctx: Context): void {
    for (const requirement of versionRequirements(ctx.parsed, ctx.model, ctx.knowledge)) {
        if (requirement.met === false) {
            ctx.out.push({
                ...requirement.range,
                message: unmetVersionMessage(requirement),
                severity: 'warning',
                code: requirement.resource ? 'unsatisfiedRequireVersion' : 'dscVersionUnsatisfied',
            });
        }
    }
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

type Report = (start: number, end: number, message: string, code: string, fixes?: FixSpec[], severity?: Severity) => void;

function hasKind(kinds: string[], kind: string): boolean {
    const wanted = kind.toLowerCase();
    return kinds.some(candidate => candidate.toLowerCase() === wanted);
}

function kindList(kinds: string[]): string {
    return kinds.map(kind => kind.toLowerCase()).join(' | ');
}

/** Checks the properties read from `reference(...)` against the schema of the referenced resource. */
function checkReferenceMembers(
    ctx: Context,
    call: CallNode,
    target: ResourceRef,
    report: Report,
    toRange: (start: number, end: number) => OffsetRange,
): void {
    const state = call.accessors.length > 0 ? referencedState(ctx.knowledge, target.type) : undefined;
    const step = state ? resolveAccessors(state.schema, call.accessors).find(candidate => candidate.unknown) : undefined;
    const name = step?.accessor.name;
    const range = step?.accessor.nameRange;
    // Names with an underscore are DSC's own (`_exist`, `_inDesiredState`); resources return them without declaring them.
    if (!state || !step || name === undefined || !range || name.startsWith('_')) {
        return;
    }
    const known = listProperties(step.parent, state.schema).filter(prop => !prop.schema?.writeOnly).map(prop => prop.name);
    const suggestion = closestMatch(name, known);
    report(
        range.start,
        range.end,
        `Property '${name}' is not defined by ${state.resource.type}.` + (suggestion ? ` Did you mean '${suggestion}'?` : ''),
        'unknownMember',
        suggestion ? [{ title: `Change to '${suggestion}'`, edits: [{ ...toRange(range.start, range.end), newText: suggestion }] }] : undefined,
    );
}

/** The instances an instance names in `dependsOn` with a written-out `resourceId()`. */
function dependenciesOf(ctx: Context, instance: InstanceInfo): ResourceRef[] {
    let found = ctx.dependencies.get(instance);
    if (!found) {
        found = [];
        const list = findPair(instance.map, 'dependsOn')?.value;
        for (const item of isSeq(list) ? list.items : []) {
            const ref = isScalar(item) && isExpression(item.value) ? resourceIdOf(parseExpression(item.value as string).root) : undefined;
            if (ref) {
                found.push(ref);
            }
        }
        ctx.dependencies.set(instance, found);
    }
    return found;
}

/**
 * dsc processes instances in the order they are declared, moving the ones named in `dependsOn`
 * ahead. `reference()` only sees instances that were processed already, so reading one that is
 * not a dependency works by the luck of the declaration order, or not at all.
 */
function checkReferenceOrder(ctx: Context, call: CallNode, target: ResourceRef, path: PathSegment[], report: Report): void {
    const owner = instanceForPath(ctx.model, path);
    if (!owner) {
        return;
    }
    const scope = pathKey(owner.scopePath);
    const siblings = ctx.model.instances.filter(instance => pathKey(instance.scopePath) === scope);
    const find = (ref: ResourceRef): InstanceInfo | undefined =>
        siblings.find(instance => instance.name === ref.name && instance.type?.toLowerCase() === ref.type.toLowerCase());
    const referenced = find(target);
    if (!referenced || referenced === owner) {
        return;
    }

    // A dependency of a dependency is processed first as well.
    const seen = new Set<InstanceInfo>([owner]);
    const queue = [owner];
    for (let current = queue.shift(); current; current = queue.shift()) {
        for (const ref of dependenciesOf(ctx, current)) {
            const dependency = find(ref);
            if (dependency === referenced) {
                return;
            }
            if (dependency && !seen.has(dependency)) {
                seen.add(dependency);
                queue.push(dependency);
            }
        }
    }

    const declaredLater = siblings.indexOf(referenced) > siblings.indexOf(owner);
    report(
        call.nameRange.start,
        call.accessors[0]?.start ?? call.end,
        declaredLater
            ? `reference() reads '${target.name}' before dsc has processed it: the instance is declared further down and is not listed in dependsOn.`
            : `reference() reads '${target.name}', which is not listed in dependsOn. This only works as long as '${target.name}' stays declared above this instance.`,
        'referenceWithoutDependsOn',
        dependsOnFix(ctx, owner, referenced),
        declaredLater ? 'warning' : 'information',
    );
}

/** Builds a fix that adds `target` to the `dependsOn` of `instance`, creating the list when there is none. */
function dependsOnFix(ctx: Context, instance: InstanceInfo, target: InstanceInfo): FixSpec[] | undefined {
    const quote = (text: string): string => text.replace(/'/g, "''");
    // Double quotes are right for JSON and YAML alike; unquoted, YAML would read the brackets as a list.
    const entry = JSON.stringify(`[resourceId('${quote(target.type ?? '')}', '${quote(target.name ?? '')}')]`);
    const fix = (offset: number, newText: string): FixSpec[] =>
        [{ title: `Add '${target.name}' to dependsOn`, edits: [{ start: offset, end: offset, newText }] }];
    const lines = ctx.parsed.lines;
    const lineEndOf = (offset: number): number => lines.lineEnd(lines.positionAt(offset).line);
    const inline = ctx.parsed.isJson || !!instance.map.flow;

    const pair = findPair(instance.map, 'dependsOn');
    if (pair) {
        const list = pair.value;
        const range = isSeq(list) ? rangeOf(list) : undefined;
        if (isSeq(list) && range) {
            const last = rangeOf(list.items[list.items.length - 1] as Node | undefined);
            if (list.flow || ctx.parsed.isJson) {
                return last ? fix(last.end, `, ${entry}`) : ctx.parsed.text[range.end - 1] === ']' ? fix(range.end - 1, entry) : undefined;
            }
            const indent = ' '.repeat(lines.positionAt(range.start).character);
            return fix(lineEndOf(Math.max(range.start, range.end - 1)), `${ctx.eol}${indent}- ${entry}`);
        }
        const keyRange = rangeOf(pair.key as Node | undefined);
        const empty = list === null || list === undefined || (isScalar(list) && (list.value === null || list.value === ''));
        if (inline || !keyRange || !empty) {
            return undefined;
        }
        const indent = ' '.repeat(lines.positionAt(keyRange.start).character + 2);
        return fix(lineEndOf(keyRange.end), `${ctx.eol}${indent}- ${entry}`);
    }

    // No list yet: it reads best right below the type.
    const anchor = findPair(instance.map, 'type') ?? findPair(instance.map, 'name');
    const keyRange = rangeOf(anchor?.key as Node | undefined);
    const valueRange = rangeOf(anchor?.value as Node | undefined);
    if (!keyRange || !valueRange) {
        return undefined;
    }
    if (ctx.parsed.isJson) {
        const mapRange = rangeOf(instance.map);
        const multiline = !!mapRange && /[\r\n]/.test(ctx.parsed.text.slice(mapRange.start, mapRange.end));
        const indent = (lines.lineText(lines.positionAt(keyRange.start).line).match(/^\s*/) ?? [''])[0];
        return fix(valueRange.end, multiline ? `,${ctx.eol}${indent}"dependsOn": [${entry}]` : `, "dependsOn": [${entry}]`);
    }
    if (inline) {
        return undefined;
    }
    const indent = ' '.repeat(lines.positionAt(keyRange.start).character);
    return fix(lineEndOf(Math.max(valueRange.start, valueRange.end - 1)), `${ctx.eol}${indent}dependsOn:${ctx.eol}${indent}  - ${entry}`);
}

/** A value as an expression: what `dsc` made of it when that is known, what is worked out here otherwise. */
function expressionOf(ctx: Context, value: unknown): ParsedExpression | undefined {
    if (typeof value !== 'string' || !isExpression(value)) {
        return undefined;
    }
    const serverResult = ctx.parsedExpressions?.get(value);
    if (serverResult && !serverResult.isExpression) {
        return undefined;
    }
    return serverResult && serverResult.ast !== undefined ? fromServerAst(serverResult) : parseExpression(value);
}

function checkExpressions(ctx: Context): void {
    const functions = allFunctions(ctx.model, ctx.knowledge);
    const byName = new Map(functions.map(fn => [fn.name, fn]));
    const builtinsKnown = ctx.knowledge.getFunctions().length > 0;

    walk(ctx.parsed, (node, path) => {
        if (!EXPRESSION_SECTIONS.has(String(path[0]))) {
            return;
        }
        if (isAlias(node)) {
            if (path[0] !== 'functions') {
                noteAliasUsage(ctx, node);
            }
            return;
        }
        if (isSeq(node)) {
            checkUnquotedExpression(ctx, node);
            // What it would read once it has its quotes counts as read.
            const unquoted = path[0] !== 'functions' ? unquotedExpression(ctx, node) : undefined;
            if (unquoted) {
                noteUsage(ctx, parseExpression(unquoted.source));
            }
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
        const report: Report = (start, end, message, code, fixes, severity = 'warning') => {
            ctx.out.push({ ...toRange(start, end), message, severity, code, fixes: mapper ? fixes : undefined });
        };

        const expression = expressionOf(ctx, value);
        if (!expression) {
            return;
        }
        for (const error of expression.errors) {
            report(error.start, error.end, `Invalid expression: ${error.message}`, 'expression');
        }
        const complete = expression.errors.length === 0;
        // Inside user-defined functions `parameters()` refers to the function's own parameters.
        const checkReferences = path[0] !== 'functions';
        if (checkReferences) {
            noteUsage(ctx, expression);
        }

        for (const call of expression.calls) {
            const target = referenceTarget(call);
            if (target) {
                checkReferenceMembers(ctx, call, target, report, toRange);
                if (path[0] === 'resources') {
                    checkReferenceOrder(ctx, call, target, path, report);
                }
            }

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

            if (complete) {
                call.args.forEach((argument, index) => {
                    const accepted = acceptedKinds(fn, index);
                    const actual = accepted ? argumentKinds(argument, ctx.model, byName, checkReferences) : undefined;
                    if (!accepted || !actual || actual.kinds.some(kind => hasKind(accepted, kind))) {
                        return;
                    }
                    // Text is what most functions want, and `string()` turns anything into it.
                    const toText = byName.get('string');
                    const convertible = hasKind(accepted, 'String') && !!toText
                        && actual.kinds.every(kind => hasKind(acceptedKinds(toText, 0) ?? [], kind));
                    report(
                        argument.start,
                        argument.end,
                        `'${call.name}' expects ${kindList(accepted)} for argument ${index + 1} but got ${kindList(actual.kinds)}${actual.origin ? ` (${actual.origin})` : ''}.`,
                        'argumentType',
                        convertible
                            ? [{
                                title: 'Convert with string()',
                                edits: [
                                    { ...toRange(argument.start, argument.start), newText: 'string(' },
                                    { ...toRange(argument.end, argument.end), newText: ')' },
                                ],
                            }]
                            : undefined,
                    );
                });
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

// ----------------------------------------------------------------------------
// Unused parameters and variables
// ----------------------------------------------------------------------------

/** Records the parameters and variables that an expression reads. */
function noteUsage(ctx: Context, expression: ParsedExpression): void {
    for (const call of expression.calls) {
        if (call.name !== 'parameters' && call.name !== 'variables') {
            continue;
        }
        const usage = ctx.usage[call.name];
        const name = call.args[0];
        if (name?.kind === 'string') {
            usage.names.add(name.value);
        }
        if (name?.kind !== 'string' || expression.errors.length > 0) {
            usage.computed = true;
        }
    }
}

/**
 * Records what the value behind an alias reads. The anchor can be in a part of the document where
 * expressions are not looked at, such as `metadata` or a user-defined function, and the value
 * still is an expression where the alias puts it.
 */
function noteAliasUsage(ctx: Context, node: unknown, seen = new Set<unknown>()): void {
    const value = isAlias(node) ? node.resolve(ctx.parsed.doc) : node;
    // An alias can be inside the value of its own anchor.
    if (!value || seen.has(value)) {
        return;
    }
    seen.add(value);
    if (isScalar(value)) {
        const expression = expressionOf(ctx, value.value);
        if (expression) {
            noteUsage(ctx, expression);
        }
    } else if (isSeq(value)) {
        const unquoted = unquotedExpression(ctx, value);
        if (unquoted) {
            noteUsage(ctx, parseExpression(unquoted.source));
        }
        value.items.forEach(item => noteAliasUsage(ctx, item, seen));
    } else if (isMap(value)) {
        value.items.forEach(item => noteAliasUsage(ctx, isPair(item) ? item.value : undefined, seen));
    }
}

/**
 * Marks the parameters and variables of the document that no expression reads. They are usually
 * a leftover, or the other end of a typo. This runs after the expressions have been looked at.
 */
function checkUnused(ctx: Context): void {
    const kinds = [
        { section: 'parameters', label: 'parameter', code: 'unusedParameter', declared: [...ctx.model.parameters.values()] },
        { section: 'variables', label: 'variable', code: 'unusedVariable', declared: [...ctx.model.variables.values()] },
    ] as const;
    for (const { section, label, code, declared } of kinds) {
        const usage = ctx.usage[section];
        const sectionPair = findPair(ctx.parsed.doc.contents, section);
        if (usage.computed || !sectionPair || !isMap(sectionPair.value)) {
            continue;
        }
        for (const { name, pair } of declared) {
            const range = usage.names.has(name) ? undefined : pairRange(pair);
            if (!range) {
                continue;
            }
            ctx.out.push({
                ...range,
                message: `${label.charAt(0).toUpperCase()}${label.slice(1)} '${name}' is never used.`,
                severity: 'hint',
                code,
                unnecessary: true,
                fixes: removeEntryFix(ctx, sectionPair, sectionPair.value, pair, `Remove ${label} '${name}'`),
            });
        }
    }
}

/** From the key of a pair to the end of its value. */
function pairRange(pair: Pair<unknown, unknown>): OffsetRange | undefined {
    const key = rangeOf(pair.key as Node | undefined);
    return key ? { start: key.start, end: Math.max(key.end, rangeOf(pair.value as Node | null)?.end ?? key.end) } : undefined;
}

/** Whether the text from `start` to `end` has an anchor (`&name`) that an alias outside of it stands for. */
function anchorNeeded(ctx: Context, start: number, end: number): boolean {
    const inside = (node: Node | undefined): boolean => !!node?.range && node.range[0] >= start && node.range[0] < end;
    ctx.aliases ??= aliasLinks(ctx.parsed);
    return ctx.aliases.some(({ alias, target }) => inside(target) && !inside(alias));
}

/**
 * The fix that takes an entry out of a top-level section such as `parameters`. There is none when
 * the entry has an anchor that the rest of the document needs.
 */
function removeEntryFix(ctx: Context, section: Pair<unknown, unknown>, map: YAMLMap, entry: Pair<unknown, unknown>, title: string): FixSpec[] | undefined {
    const entries = map.items.filter(isPair);
    const index = entries.indexOf(entry);
    const own = pairRange(entry);
    if (index < 0 || !own) {
        return undefined;
    }
    const remove = (start: number, end: number): FixSpec[] | undefined =>
        anchorNeeded(ctx, start, end) ? undefined : [{ title, edits: [{ start, end, newText: '' }] }];

    if (ctx.parsed.isJson || map.flow) {
        // One comma goes along: the one behind the entry, or the one before it when it is the last.
        const next = index + 1 < entries.length ? pairRange(entries[index + 1]) : undefined;
        const previous = index > 0 ? pairRange(entries[index - 1]) : undefined;
        if (next) {
            return remove(own.start, next.start);
        }
        if (previous) {
            return remove(previous.end, own.end);
        }
        // The only entry: a comma behind it would be left with nothing in front of it.
        const rest = ctx.parsed.text.slice(own.end, rangeOf(map)?.end ?? own.end);
        return remove(own.start, own.end + (/^\s*,/.exec(rest)?.[0].length ?? 0));
    }

    // Block style: whole lines go. The only entry takes the section with it, which would be left empty.
    const lines = ctx.parsed.lines;
    const start = entries.length === 1 ? rangeOf(section.key as Node | undefined)?.start : own.start;
    if (start === undefined) {
        return undefined;
    }
    const first = lines.positionAt(start);
    if (lines.lineText(first.line).slice(0, first.character).trim() !== '') {
        return undefined;
    }
    const lastLine = lines.positionAt(Math.max(own.start, own.end - 1)).line;
    if (lastLine + 1 < lines.lineCount) {
        return remove(lines.lineStart(first.line), lines.lineStart(lastLine + 1));
    }
    // The last line of the document has no line break behind it; the one before the entry goes instead.
    return remove(first.line > 0 ? lines.lineEnd(first.line - 1) : 0, lines.lineEnd(lastLine));
}

// ----------------------------------------------------------------------------
// Include paths
// ----------------------------------------------------------------------------

function includePathIssueMessage(rawPath: string, issue: IncludePathIssue): string {
    switch (issue) {
        case 'escapesBaseDir':
            return `Include path '${rawPath}' cannot navigate above the document's folder.`;
        case 'driveRelative':
            return `Include path '${rawPath}' cannot use a drive-relative path.`;
        case 'uncOrDevice':
            return `Include path '${rawPath}' cannot use a UNC or device path.`;
    }
}

function checkIncludePaths(ctx: Context, includeChecker: IncludeFileChecker | undefined): void {
    for (const entry of collectIncludePaths(ctx.parsed, ctx.knowledge)) {
        if (entry.issue) {
            ctx.out.push({
                ...entry.range,
                message: includePathIssueMessage(entry.rawPath, entry.issue),
                severity: 'warning',
                code: 'invalidIncludePath',
            });
            continue;
        }
        if (includeChecker?.baseDir && !includeChecker.fileExists(includeChecker.baseDir, entry.rawPath)) {
            ctx.out.push({
                ...entry.range,
                message: `Included file '${entry.rawPath}' was not found.`,
                severity: 'warning',
                code: 'missingIncludeFile',
            });
        }
    }
}
