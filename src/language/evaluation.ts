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
import { ParsedDocument, getNode, toValue } from './yamlDoc';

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
    /** The parameter or output whose definition the expression is written in. */
    owner?: { kind: 'parameter' | 'output'; name: string };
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

function record(value: unknown): Record<string, unknown> | undefined {
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function has(object: Record<string, unknown>, name: string): boolean {
    return Object.prototype.hasOwnProperty.call(object, name);
}

/** Whether a parameter or output is declared with a secure type. */
function isSecure(definition: unknown): boolean {
    const type = record(definition)?.type;
    return typeof type === 'string' && /^secure/i.test(type);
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
    // Everything is read from the document as a plain value, with YAML aliases followed. That is
    // what dsc is given, so what is checked here and what dsc sees can't differ.
    const document = record(toValue(parsed, getNode(parsed, request.scope)));
    const expression = parseExpression(request.expression);
    if (!document || !expression.root || expression.errors.length > 0) {
        return { kind: 'none' };
    }
    const parameters = record(document.parameters) ?? {};
    const variables = record(document.variables) ?? {};
    // A parameters file is input for the document itself, not for the ones nested in it.
    const supplied = request.scope.length === 0 && values ? values : {};
    const isSupplied = (name: string): boolean => has(supplied, name);

    // What a secure parameter or output is made of is as secret as the result.
    const owner = request.owner;
    const owners = owner?.kind === 'parameter' ? parameters : record(document.outputs) ?? {};
    if (owner && has(owners, owner.name) && isSecure(owners[owner.name])) {
        return { kind: 'unknown', reason: `hidden, because it is part of the secure ${owner.kind} \`${owner.name}\`.` };
    }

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
    const need = (kind: 'parameters' | 'variables', name: string): void => {
        const needed = kind === 'parameters' ? neededParameters : neededVariables;
        if (needed.has(name)) {
            return;
        }
        needed.add(name);
        if (kind === 'variables') {
            expressionsIn(has(variables, name) ? variables[name] : undefined, pending);
        } else if (!isSupplied(name) && has(parameters, name)) {
            // dsc works a default out only for a parameter that is given no value.
            expressionsIn(record(parameters[name])?.defaultValue, pending);
        }
    };
    while (pending.length > 0) {
        for (const call of parseExpression(pending.pop() as string).calls) {
            functions.add(call.name);
            if (call.name !== 'parameters' && call.name !== 'variables') {
                continue;
            }
            const argument = call.args[0];
            if (argument?.kind === 'string') {
                need(call.name, argument.value);
            } else if (!computedName) {
                // Which parameter or variable is read is itself worked out, so any of them could be.
                computedName = true;
                Object.keys(parameters).forEach(name => need('parameters', name));
                Object.keys(variables).forEach(name => need('variables', name));
            }
        }
    }

    // Undefined names are reported as problems in the document; there is no value to show.
    if ([...neededParameters].some(name => !has(parameters, name)) || [...neededVariables].some(name => !has(variables, name))) {
        return { kind: 'none' };
    }
    if (functions.has('copyIndex')) {
        return { kind: 'unknown', reason: 'differs for every iteration of the copy loop.' };
    }
    const secure = [...neededParameters].find(name => isSecure(parameters[name]));
    if (secure !== undefined) {
        return {
            kind: 'unknown',
            reason: computedName
                ? `hidden, because it could read the secure parameter \`${secure}\`.`
                : `hidden, because \`${secure}\` is a secure parameter.`,
        };
    }
    const hasDefault = (name: string): boolean => has(record(parameters[name]) ?? {}, 'defaultValue');
    const unset = [...neededParameters].find(name => !hasDefault(name) && !isSupplied(name));
    if (unset !== undefined) {
        return { kind: 'unknown', reason: `not set. Parameter \`${unset}\` has no default value, and no parameters file sets one.` };
    }

    // The hover shows the definition; when that is the value, it isn't repeated.
    const defined = request.defined;
    if (defined?.kind === 'variable' && !hasExpression(variables[defined.name])) {
        return { kind: 'none' };
    }
    if (defined?.kind === 'parameter' && !isSupplied(defined.name) && !hasExpression(record(parameters[defined.name])?.defaultValue)) {
        return { kind: 'none' };
    }

    // dsc works variables out in the order they are declared; that order is kept.
    const pick = (all: Record<string, unknown>, needed: Set<string>): Record<string, unknown> | undefined => {
        const picked = Object.keys(all).filter(name => needed.has(name)).map(name => [name, all[name]]);
        return picked.length > 0 ? Object.fromEntries(picked) : undefined;
    };
    const config: Record<string, unknown> = {
        $schema: typeof document.$schema === 'string' ? document.$schema : DEFAULT_SCHEMA,
        parameters: pick(parameters, neededParameters),
        variables: pick(variables, neededVariables),
        functions: [...functions].some(name => name.includes('.')) ? document.functions : undefined,
        resources: [{ name: 'value', type: CARRIER_TYPE, properties: { output: request.expression } }],
    };

    // dsc takes `{ value: ... }` for a wrapper when every value it is given is an object. Wrapping
    // each one keeps a value that is such an object itself from being unwrapped.
    const input = [...neededParameters].filter(isSupplied).map(name => [name, { value: supplied[name] }]);
    return {
        kind: 'run',
        config: JSON.stringify(config),
        parameters: input.length > 0 ? JSON.stringify({ parameters: Object.fromEntries(input) }) : undefined,
    };
}

/** True when a value holds what dsc wraps a secure value in: `{ secureString: ... }` or `{ secureObject: ... }`. */
function holdsSecureValue(value: unknown, depth = 0): boolean {
    if (!value || typeof value !== 'object' || depth > 32) {
        return false;
    }
    const keys = Array.isArray(value) ? [] : Object.keys(value);
    if (keys.length === 1 && (keys[0] === 'secureString' || keys[0] === 'secureObject')) {
        return true;
    }
    return Object.values(value).some(item => holdsSecureValue(item, depth + 1));
}

/**
 * The value in a document that dsc resolved from a plan. `found` is false when it isn't there.
 * A secure value is not handed on: `secure` is set instead. The plan keeps those away from dsc,
 * so this only matters when that went wrong.
 */
export function resolvedValue(resolved: unknown): { found: boolean; value?: unknown; secure?: boolean } {
    const resources = record(resolved)?.resources;
    const properties = Array.isArray(resources) ? record(record(resources[0])?.properties) : undefined;
    if (!properties || !has(properties, 'output')) {
        return { found: false };
    }
    return holdsSecureValue(properties.output) ? { found: true, secure: true } : { found: true, value: properties.output };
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
