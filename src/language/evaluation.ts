// Copyright (c) LibreDsc.
// Licensed under the MIT License.

/**
 * Working out the value of an expression before the document runs. dsc does the work: it is given
 * a small configuration document that holds the expression and what the expression reads, and
 * resolves it without invoking a resource (`dsc config resolve`). This module decides what goes
 * into that document and puts the answer into words.
 */

import { PathSegment } from '../types';
import { isExpression, parseExpression } from './expressions';
import { ParsedDocument, findPair, getNode, isMap, isPair, keyOf, scalarString, toValue } from './yamlDoc';

/** What a hover wants the value of. */
export interface EvaluationRequest {
    /** The expression, in brackets. */
    expression: string;
    /**
     * Path of the configuration document the expression belongs to: empty for the document itself,
     * the `properties` of a group for a nested one. Parameters and variables are looked up there.
     */
    scope: PathSegment[];
    /** The parameter or variable whose definition the hover shows already. */
    defined?: { kind: 'parameter' | 'variable'; name: string };
}

export type EvaluationPlan =
    /** Ask dsc: `config` is the document to resolve, `parameters` the input for `--parameters`. */
    | { kind: 'run'; config: string; parameters?: string }
    /** The value can't be shown; `reason` completes the sentence "Value: ...". */
    | { kind: 'unknown'; reason: string }
    /** There is nothing to add to the hover. */
    | { kind: 'none' };

const DEFAULT_SCHEMA = 'https://aka.ms/dsc/schemas/v3/bundled/config/document.json';
/** Echoes its input, so the resolved document carries the value. Nothing is invoked. */
const CARRIER_TYPE = 'Microsoft.DSC.Debug/Echo';
const MAX_VALUE_LINES = 30;
const MAX_INLINE_LENGTH = 80;

interface ScopeParameter {
    definition: unknown;
    type?: string;
    hasDefault: boolean;
    defaultValue?: unknown;
}

function entries(map: unknown): [string, unknown][] {
    if (!isMap(map)) {
        return [];
    }
    const result: [string, unknown][] = [];
    for (const pair of map.items) {
        const name = isPair(pair) ? keyOf(pair) : undefined;
        if (name !== undefined) {
            result.push([name, pair.value]);
        }
    }
    return result;
}

/** Collects the expressions in a value, at any depth. */
function expressionsIn(value: unknown, out: string[], depth = 0): void {
    if (typeof value === 'string') {
        if (isExpression(value)) {
            out.push(value);
        }
    } else if (value && typeof value === 'object' && depth < 32) {
        Object.values(value).forEach(item => expressionsIn(item, out, depth + 1));
    }
}

function hasExpression(value: unknown): boolean {
    const found: string[] = [];
    expressionsIn(value, found);
    return found.length > 0;
}

/**
 * Decides how to find the value of an expression.
 *
 * Only the parameters and variables the expression reads, directly or through a variable, go into
 * the document for dsc. That keeps a problem elsewhere in the document from getting in the way,
 * and it is what keeps secrets out: dsc returns the value of a secure parameter as plain text, so
 * an expression that reads one is never passed on.
 *
 * @param values The values a parameters file sets, by parameter name.
 */
export function planEvaluation(parsed: ParsedDocument, request: EvaluationRequest, values?: Record<string, unknown>): EvaluationPlan {
    const scope = getNode(parsed, request.scope);
    const expression = parseExpression(request.expression);
    if (!isMap(scope) || !expression.root || expression.errors.length > 0) {
        return { kind: 'none' };
    }

    const parameters = new Map<string, ScopeParameter>();
    for (const [name, node] of entries(findPair(scope, 'parameters')?.value)) {
        const defaultPair = findPair(node, 'defaultValue');
        parameters.set(name, {
            definition: toValue(parsed, node),
            type: scalarString(findPair(node, 'type')?.value),
            hasDefault: !!defaultPair,
            defaultValue: defaultPair ? toValue(parsed, defaultPair.value) : undefined,
        });
    }
    const variables = new Map<string, unknown>(
        entries(findPair(scope, 'variables')?.value).map(([name, node]) => [name, toValue(parsed, node)]),
    );
    // A parameters file is input for the document itself, not for the ones nested in it.
    const supplied = request.scope.length === 0 && values ? values : {};
    const isSupplied = (name: string): boolean => Object.prototype.hasOwnProperty.call(supplied, name);

    // A lambda is only a value to the function it is handed to, and its variables only exist inside it.
    const own = new Set(expression.calls.map(call => call.name));
    if (expression.root.name === 'lambda') {
        return { kind: 'none' };
    }
    if (own.has('lambdaVariables') && !own.has('lambda')) {
        return { kind: 'unknown', reason: 'differs for every item the lambda is applied to.' };
    }

    // Follow what the expression reads: parameters, variables, and what those read in turn.
    const neededParameters = new Set<string>();
    const neededVariables = new Set<string>();
    const functions = new Set<string>();
    let computedName = false;
    const pending = [request.expression];
    while (pending.length > 0) {
        for (const call of parseExpression(pending.pop() as string).calls) {
            functions.add(call.name);
            if (call.name !== 'parameters' && call.name !== 'variables') {
                continue;
            }
            const argument = call.args[0];
            if (argument?.kind !== 'string') {
                computedName = true;
                continue;
            }
            const needed = call.name === 'parameters' ? neededParameters : neededVariables;
            if (needed.has(argument.value)) {
                continue;
            }
            needed.add(argument.value);
            if (call.name === 'parameters') {
                expressionsIn(parameters.get(argument.value)?.defaultValue, pending);
            } else {
                expressionsIn(variables.get(argument.value), pending);
            }
        }
    }
    if (computedName) {
        // Which parameter or variable is read is itself worked out, so any of them could be.
        parameters.forEach((_parameter, name) => neededParameters.add(name));
        variables.forEach((_value, name) => neededVariables.add(name));
    }

    // Undefined names are reported as problems in the document; there is no value to show.
    if ([...neededParameters].some(name => !parameters.has(name)) || [...neededVariables].some(name => !variables.has(name))) {
        return { kind: 'none' };
    }
    if (functions.has('copyIndex')) {
        return { kind: 'unknown', reason: 'differs for every iteration of the copy loop.' };
    }
    const secure = [...neededParameters].find(name => /^secure/i.test(parameters.get(name)?.type ?? ''));
    if (secure !== undefined) {
        return {
            kind: 'unknown',
            reason: computedName
                ? `hidden, because it could read the secure parameter \`${secure}\`.`
                : `hidden, because \`${secure}\` is a secure parameter.`,
        };
    }
    const unset = [...neededParameters].find(name => !parameters.get(name)?.hasDefault && !isSupplied(name));
    if (unset !== undefined) {
        return { kind: 'unknown', reason: `not set. Parameter \`${unset}\` has no default value, and no parameters file sets one.` };
    }

    // The hover shows the definition; when that is the value, it isn't repeated.
    const defined = request.defined;
    if (defined?.kind === 'variable' && !hasExpression(variables.get(defined.name))) {
        return { kind: 'none' };
    }
    if (defined?.kind === 'parameter' && !isSupplied(defined.name) && !hasExpression(parameters.get(defined.name)?.defaultValue)) {
        return { kind: 'none' };
    }

    const config: Record<string, unknown> = { $schema: scalarString(findPair(scope, '$schema')?.value) ?? DEFAULT_SCHEMA };
    // dsc works variables out in the order they are declared; that order is kept.
    const pick = <T>(all: Map<string, T>, needed: Set<string>, value: (item: T) => unknown): Record<string, unknown> | undefined => {
        const picked = [...all].filter(([name]) => needed.has(name)).map(([name, item]) => [name, value(item)]);
        return picked.length > 0 ? Object.fromEntries(picked) : undefined;
    };
    config.parameters = pick(parameters, neededParameters, parameter => parameter.definition);
    config.variables = pick(variables, neededVariables, value => value);
    if ([...functions].some(name => name.includes('.'))) {
        config.functions = toValue(parsed, findPair(scope, 'functions')?.value);
    }
    config.resources = [{ name: 'value', type: CARRIER_TYPE, properties: { output: request.expression } }];

    const suppliedValues = [...neededParameters].filter(isSupplied).map(name => [name, supplied[name]]);
    return {
        kind: 'run',
        config: JSON.stringify(config),
        parameters: suppliedValues.length > 0 ? JSON.stringify({ parameters: Object.fromEntries(suppliedValues) }) : undefined,
    };
}

/** The value in a document that dsc resolved from a plan. `found` is false when it isn't there. */
export function resolvedValue(resolved: unknown): { found: boolean; value?: unknown } {
    const resources = resolved && typeof resolved === 'object' ? (resolved as { resources?: unknown }).resources : undefined;
    const properties = Array.isArray(resources) && resources[0] && typeof resources[0] === 'object'
        ? (resources[0] as { properties?: unknown }).properties
        : undefined;
    return properties && typeof properties === 'object' && 'output' in properties
        ? { found: true, value: (properties as { output: unknown }).output }
        : { found: false };
}

/** Markdown that shows a value: on the line itself when it is short, in a block when it isn't. */
export function describeValue(value: unknown): string {
    const compact = JSON.stringify(value) ?? 'null';
    if (compact.length <= MAX_INLINE_LENGTH && !compact.includes('`')) {
        return `Value: \`${compact}\``;
    }
    const json = JSON.stringify(value, null, 2);
    const lines = json.split('\n');
    const shown = lines.length > MAX_VALUE_LINES ? [...lines.slice(0, MAX_VALUE_LINES), `… ${lines.length - MAX_VALUE_LINES} more lines`] : lines;
    // The fence has to be longer than any run of backticks in the value.
    const longest = Math.max(0, ...(json.match(/`+/g) ?? []).map(run => run.length));
    const fence = '`'.repeat(Math.max(3, longest + 1));
    return `Value:\n\n${fence}json\n${shown.join('\n')}\n${fence}`;
}

/** Says why dsc gave no value, from the message it stopped with. Completes the sentence "Value: ...". */
export function explainFailure(message: string): string {
    const text = message.replace(/^(Parameter input failure: |Validation: |Parser: |Failed to resolve resource '[^']*': )+/, '').trim();
    const runtime = text.match(/^Function '([^']+)' requires runtime information/);
    if (runtime) {
        return `only known when the document runs. \`${runtime[1]}()\` needs the computer it runs on.`;
    }
    return `dsc could not work it out. ${text.replace(/[\\`*_{}[\]<>]/g, '\\$&')}`;
}
