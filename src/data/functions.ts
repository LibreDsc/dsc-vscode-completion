// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import { DscFunction } from '../types';
import bundled from './builtinFunctions.json';

function titleCase(value: unknown): string {
    const text = String(value);
    return text === 'cidr' ? 'CIDR' : text.charAt(0).toUpperCase() + text.slice(1);
}

function names(value: unknown): string[] | undefined {
    return Array.isArray(value) ? value.map(titleCase) : undefined;
}

/**
 * Normalises a function definition as printed by `dsc function list` (or stored in the bundled
 * list). dsc reports "any number of arguments" as the largest unsigned integer.
 */
export function normalizeFunction(raw: unknown): DscFunction | undefined {
    if (!raw || typeof raw !== 'object') {
        return undefined;
    }
    const data = raw as Record<string, unknown>;
    if (typeof data.name !== 'string' || data.name.length === 0) {
        return undefined;
    }
    const maxArgs = typeof data.maxArgs === 'number' && data.maxArgs < 1e9 ? data.maxArgs : Infinity;
    return {
        name: data.name,
        description: typeof data.description === 'string' ? data.description : '',
        syntax: typeof data.syntax === 'string' && data.syntax.length > 0 ? data.syntax : `${data.name}()`,
        constraints: typeof data.constraints === 'string' && data.constraints.length > 0 ? data.constraints : undefined,
        category: names(data.category) ?? [],
        minArgs: typeof data.minArgs === 'number' ? data.minArgs : 0,
        maxArgs,
        acceptedArgOrderedTypes: Array.isArray(data.acceptedArgOrderedTypes)
            ? data.acceptedArgOrderedTypes.map(group => names(group) ?? [])
            : undefined,
        remainingArgAcceptedTypes: names(data.remainingArgAcceptedTypes),
        returnTypes: names(data.returnTypes),
    };
}

/** Functions built into dsc at the time the extension was packaged; see scripts/generate-builtin-functions.js. */
export function bundledFunctions(): DscFunction[] {
    return (bundled.functions as unknown[])
        .map(normalizeFunction)
        .filter((fn): fn is DscFunction => !!fn);
}

export const bundledFunctionsSource: string = bundled.generatedFrom;
