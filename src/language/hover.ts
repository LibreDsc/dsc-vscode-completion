// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import { DscKnowledge, ExpressionParseResult, JsonSchema, OffsetRange, PathSegment } from '../types';
import { describeType, listProperties, requiredProperties } from '../schemaUtils';
import { allFunctions, functionDocumentation, resourceDocumentation } from './completions';
import { getCursorContext } from './context';
import { DocModel, buildModel, isInstanceScope, resolveSchema } from './docModel';
import { EvaluationRequest } from './evaluation';
import { EXPRESSION_SECTIONS, accessorAt, fromServerAst, isExpression, parseExpression, syntaxParameters, tokenAt } from './expressions';
import { referenceTarget, referencedState, resolveAccessors } from './references';
import { describeInstalled, versionRequirements } from './versionRequirements';
import { ParsedDocument, isScalar, locate, rangeOf, valueOffsetMapper } from './yamlDoc';
import type { Scalar } from 'yaml';

export interface HoverSpec {
    /** Markdown. */
    contents: string;
    range: OffsetRange;
    /** Set when the hover is about something that has a value dsc can work out before the document runs. */
    evaluate?: EvaluationRequest;
}

function samePath(a: PathSegment[], b: PathSegment[]): boolean {
    return a.length === b.length && a.every((segment, index) => segment === b[index]);
}

/** Returns the expression string under `offset`, if the cursor is inside an expression scalar. */
export function expressionAt(parsed: ParsedDocument, offset: number): string | undefined {
    const located = locate(parsed, offset);
    if (!located || located.role === 'key' || !isScalar(located.node)) {
        return undefined;
    }
    return isExpression(located.node.value) ? (located.node.value as string) : undefined;
}

export function getHover(
    parsed: ParsedDocument,
    offset: number,
    knowledge: DscKnowledge,
    parsedExpressions?: ReadonlyMap<string, ExpressionParseResult>,
): HoverSpec | undefined {
    const located = locate(parsed, offset);
    if (!located) {
        return undefined;
    }
    const range = rangeOf(located.node);
    if (!range) {
        return undefined;
    }
    const model = buildModel(parsed, knowledge);
    // On a version requirement: what this computer has, and whether that is enough.
    const requirement = versionRequirements(parsed, model, knowledge).find(candidate => samePath(candidate.path, located.path));
    const installed = requirement ? describeInstalled(requirement) : undefined;

    if (located.role === 'key') {
        const described = keyHover(model, knowledge, located.path, range);
        return described && installed ? { ...described, contents: `${described.contents}\n\n${installed}` } : described;
    }

    if (!isScalar(located.node)) {
        return undefined;
    }
    const value = located.node.value;
    if (isExpression(value)) {
        return expressionHover(parsed, located.node, offset, model, knowledge, located.path, parsedExpressions?.get(value as string));
    }
    if (installed) {
        return { contents: installed, range };
    }

    const instance = model.instances.find(candidate => samePath([...candidate.path, 'type'], located.path));
    if (instance && typeof value === 'string') {
        const resource = knowledge.getResource(value);
        if (resource) {
            return { contents: resourceDocumentation(resource), range };
        }
        if (knowledge.isReady()) {
            return { contents: `**${value}**\n\nThis resource type was not found by dsc on this machine.`, range };
        }
    }
    return undefined;
}

function keyHover(model: DocModel, knowledge: DscKnowledge, path: PathSegment[], range: OffsetRange): HoverSpec | undefined {
    const resolved = resolveSchema(model, knowledge, path);
    const schema = resolved.schema;
    if (!schema) {
        return undefined;
    }
    const name = String(path[path.length - 1]);
    const description = (schema.markdownDescription as string | undefined) || schema.description || schema.title;
    const type = describeType(schema, resolved.root);
    const parent = resolveSchema(model, knowledge, path.slice(0, -1));
    const declared = listProperties(parent.schema, parent.root).some(prop => prop.name.toLowerCase() === name.toLowerCase());
    // Names the user chose (a parameter, a variable, free-form data) have nothing worth showing.
    if (!description && (!type || !declared)) {
        return undefined;
    }
    const required = requiredProperties(parent.schema, parent.root).includes(name);
    return { contents: describeProperty(name, schema, resolved.root, required), range };
}

/** Markdown for a property: its type, description, allowed values and default. */
function describeProperty(name: string, schema: JsonSchema, root: JsonSchema, required: boolean): string {
    const description = (schema.markdownDescription as string | undefined) || schema.description || schema.title;
    const type = describeType(schema, root);
    const lines = [`**${name}**${type ? ` — \`${type}\`` : ''}${required ? ' *(required)*' : ''}`];
    if (schema.deprecated || schema.deprecationMessage) {
        lines.push(`*Deprecated${typeof schema.deprecationMessage === 'string' ? `: ${schema.deprecationMessage}` : ''}*`);
    }
    if (description) {
        lines.push(description);
    }
    if (Array.isArray(schema.enum) && schema.enum.length > 0) {
        lines.push(`Allowed values: ${schema.enum.map(value => `\`${JSON.stringify(value)}\``).join(', ')}`);
    }
    if (schema.default !== undefined) {
        lines.push(`Default: \`${JSON.stringify(schema.default)}\``);
    }
    if (schema.readOnly) {
        lines.push('*Read-only: the resource reports this property but you cannot set it.*');
    }
    return lines.join('\n\n');
}

/**
 * Where the value of an expression at `path` is worked out. `scope` is the configuration document
 * that dsc resolves it in: the document itself (an empty path) or the `properties` of the group
 * it is in, which is a document of its own, with its own parameters, variables and functions.
 * Undefined where dsc doesn't work expressions out, or where they mean something else.
 */
function evaluationTarget(model: DocModel, knowledge: DscKnowledge, path: PathSegment[]): Pick<EvaluationRequest, 'scope' | 'owner'> | undefined {
    let scope: PathSegment[] = [];
    // The instances whose `properties` the path is in, innermost first.
    const holders = model.instances
        .filter(instance => path.length > instance.path.length + 1
            && path[instance.path.length] === 'properties'
            && instance.path.every((segment, index) => segment === path[index]))
        .sort((a, b) => b.path.length - a.path.length);
    for (const holder of holders) {
        const properties = [...holder.path, 'properties'];
        const kind = holder.type ? knowledge.getResource(holder.type)?.kind : undefined;
        if (kind?.toLowerCase() === 'group') {
            scope = properties;
            break;
        }
        // Only a group is known to hand its nested document to dsc the way it is written.
        if (path[properties.length] === 'resources' && isInstanceScope(model, [...properties, 'resources'])) {
            return undefined;
        }
    }
    const [section, name, key] = path.slice(scope.length);
    // In `functions`, parameters() reads the arguments of the function. `metadata` is left as it is.
    if (!EXPRESSION_SECTIONS.has(String(section)) || section === 'functions' || (section === 'resources' && key === 'metadata')) {
        return undefined;
    }
    if ((section === 'parameters' || section === 'outputs') && typeof name === 'string') {
        return { scope, owner: { kind: section === 'parameters' ? 'parameter' : 'output', name } };
    }
    return { scope };
}

function quoted(name: string): string {
    return `'${name.replace(/'/g, "''")}'`;
}

function expressionHover(
    parsed: ParsedDocument,
    node: Scalar,
    offset: number,
    model: DocModel,
    knowledge: DscKnowledge,
    path: PathSegment[],
    serverResult?: ExpressionParseResult,
): HoverSpec | undefined {
    const value = node.value as string;
    if (serverResult && !serverResult.isExpression) {
        return undefined;
    }
    const mapper = valueOffsetMapper(parsed, node);
    if (!mapper) {
        return undefined;
    }
    // Find the value offset the document offset corresponds to.
    let valueOffset = 0;
    while (valueOffset < value.length && mapper(valueOffset + 1) <= offset) {
        valueOffset++;
    }

    const parsedExpression = serverResult && serverResult.ast !== undefined
        ? fromServerAst(serverResult)
        : parseExpression(value);
    const toRange = (range: OffsetRange): OffsetRange => ({ start: mapper(range.start), end: mapper(range.end) });

    // A property read from `reference(...)`: describe it like the property of the referenced resource it is.
    const accessed = accessorAt(parsedExpression, valueOffset);
    if (accessed) {
        const target = referenceTarget(accessed.call);
        const state = target ? referencedState(knowledge, target.type) : undefined;
        const step = state ? resolveAccessors(state.schema, accessed.call.accessors)[accessed.index] : undefined;
        const { name, nameRange } = accessed.call.accessors[accessed.index];
        if (!state || !step?.schema || step.unknown || name === undefined || !nameRange) {
            return undefined;
        }
        return { contents: `${describeProperty(name, step.schema, state.schema, false)}\n\n*Property of ${state.resource.type}*`, range: toRange(nameRange) };
    }

    const token = tokenAt(parsedExpression, valueOffset);
    if (!token) {
        return undefined;
    }

    const target = evaluationTarget(model, knowledge, path);

    if (token.onName) {
        const fn = allFunctions(model, knowledge).find(candidate => candidate.name === token.call.name);
        if (!fn) {
            return undefined;
        }
        return {
            contents: functionDocumentation(fn),
            range: toRange(token.call.nameRange),
            // The value of the call, with what is read from it: `.name` and `[index]`.
            evaluate: target && { expression: `[${value.slice(token.call.start, token.call.end)}]`, ...target },
        };
    }

    const argument = token.argument;
    if (!argument || argument.kind !== 'string') {
        return undefined;
    }
    const argumentRange = toRange(argument);

    if (token.call.name === 'parameters' && token.argIndex === 0) {
        const parameter = model.parameters.get(argument.value);
        if (!parameter) {
            return undefined;
        }
        const lines = [`**${parameter.name}** — parameter${parameter.type ? ` \`${parameter.type}\`` : ''}`];
        if (parameter.description) {
            lines.push(parameter.description);
        }
        if (parameter.hasDefault) {
            lines.push(`Default: \`${JSON.stringify(parameter.defaultValue)}\``);
        }
        return {
            contents: lines.join('\n\n'),
            range: argumentRange,
            evaluate: target && { expression: `[parameters(${quoted(parameter.name)})]`, ...target, defined: { kind: 'parameter', name: parameter.name } },
        };
    }

    if (token.call.name === 'variables' && token.argIndex === 0) {
        const variable = model.variables.get(argument.value);
        return variable
            ? {
                contents: `**${variable.name}** — variable\n\n\`\`\`json\n${JSON.stringify(variable.value, null, 2)}\n\`\`\``,
                range: argumentRange,
                evaluate: target && { expression: `[variables(${quoted(variable.name)})]`, ...target, defined: { kind: 'variable', name: variable.name } },
            }
            : undefined;
    }

    if (token.call.name === 'resourceId') {
        const typeArgument = token.call.args[0];
        const nameArgument = token.call.args[1];
        if (typeArgument?.kind === 'string') {
            const resource = knowledge.getResource(typeArgument.value);
            const target = nameArgument?.kind === 'string'
                ? model.instances.find(instance => instance.type?.toLowerCase() === typeArgument.value.toLowerCase() && instance.name === nameArgument.value)
                : undefined;
            const lines: string[] = [];
            if (target) {
                lines.push(`Resource instance **${target.name}** (\`${target.type}\`)`);
            }
            if (resource) {
                lines.push(resourceDocumentation(resource));
            }
            return lines.length > 0 ? { contents: lines.join('\n\n---\n\n'), range: argumentRange } : undefined;
        }
    }
    return undefined;
}

// ----------------------------------------------------------------------------
// Signature help
// ----------------------------------------------------------------------------

export interface SignatureSpec {
    label: string;
    /** Markdown. */
    documentation?: string;
    /** Ranges of the parameters within `label`. */
    parameters: OffsetRange[];
    activeParameter: number;
}

/** Signature of the function whose arguments the cursor is in, for an expression being typed. */
export function getSignatureHelp(text: string, offset: number, isJson: boolean, knowledge: DscKnowledge): SignatureSpec | undefined {
    const ctx = getCursorContext(text, offset, isJson);
    const frames = ctx?.expression?.cursor.callStack;
    if (!ctx || !frames || frames.length === 0) {
        return undefined;
    }
    const frame = frames[frames.length - 1];
    const functions = allFunctions(buildModel(ctx.parsed, knowledge), knowledge);
    const fn = functions.find(candidate => candidate.name === frame.name)
        ?? functions.find(candidate => candidate.name.toLowerCase() === frame.name.toLowerCase());
    if (!fn) {
        return undefined;
    }
    const parameters = syntaxParameters(fn.syntax);
    const documentation = [fn.description, fn.constraints ? `*${fn.constraints}*` : undefined].filter(part => !!part).join('\n\n');
    return {
        label: fn.syntax,
        documentation: documentation || undefined,
        parameters: parameters.map(parameter => parameter.range),
        activeParameter: parameters.length === 0 ? 0 : Math.min(frame.argIndex, parameters.length - 1),
    };
}
