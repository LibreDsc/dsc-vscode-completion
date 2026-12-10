// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import { stringify } from 'yaml';

/** Turns the JSON that `dsc config <operation>` prints into something a person can read. */

export type Operation = 'get' | 'test' | 'set' | 'whatIf' | 'export' | 'resolve';

export interface FlatResult {
    /** Instance name, prefixed with the names of the groups it is nested in. */
    label: string;
    name: string;
    type: string;
    result: Record<string, unknown>;
}

export interface ResultPane {
    title: string;
    content: string;
    /** The format of `content`; YAML unless stated otherwise. */
    language?: 'yaml' | 'json';
}

export interface ResultView {
    summary: string;
    /** Present when the operation has two states worth comparing. */
    left?: ResultPane;
    right: ResultPane;
    hadErrors: boolean;
    messages: string[];
    /** Number of instances that differ (test), changed (set) or would change (what-if). */
    attention: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Flattens group results: a group's `result` is the list of results of its nested instances. */
export function flattenResults(results: unknown, prefix = ''): FlatResult[] {
    if (!Array.isArray(results)) {
        return [];
    }
    const flat: FlatResult[] = [];
    for (const entry of results) {
        if (!isRecord(entry)) {
            continue;
        }
        const name = typeof entry.name === 'string' ? entry.name : '';
        const type = typeof entry.type === 'string' ? entry.type : '';
        const label = prefix ? `${prefix} / ${name}` : name;
        const result = entry.result;
        if (Array.isArray(result)) {
            flat.push(...flattenResults(result, label));
        } else if (isRecord(result) && Array.isArray(result.results)) {
            flat.push(...flattenResults(result.results, label));
        } else if (isRecord(result)) {
            flat.push({ label, name, type, result });
        }
    }
    return flat;
}

function toYaml(value: unknown): string {
    return stringify(value, { indent: 2, lineWidth: 0 }).replace(/\s+$/, '');
}

function section(label: string, type: string, note: string, state: unknown): string {
    return `# ${label} (${type})${note ? ` — ${note}` : ''}\n${toYaml({ [label || type]: state ?? null })}\n`;
}

function pick(state: unknown, keys: Set<string>): unknown {
    if (!isRecord(state)) {
        return state;
    }
    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(state)) {
        if (keys.has(key)) {
            result[key] = value;
        }
    }
    return result;
}

function strings(value: unknown): string[] {
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function plural(count: number, noun: string): string {
    return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

/**
 * @param asJson Show a document that dsc returns (the resolved configuration) as JSON rather than
 * YAML, to match the document it was made from.
 */
export function buildResultView(operation: Operation, output: unknown, source: string, asJson = false): ResultView {
    const data = isRecord(output) ? output : {};
    const hadErrors = data.hadErrors === true;
    const messages = (Array.isArray(data.messages) ? data.messages : [])
        .filter(isRecord)
        .map(message => `[${message.level ?? 'info'}] ${message.name ?? ''} (${message.type ?? ''}): ${message.message ?? ''}`);

    if (operation === 'resolve') {
        // What comes back is the configuration document itself: parameters bound, expressions
        // evaluated, copy loops expanded and included documents embedded.
        const count = Array.isArray(data.resources) ? data.resources.length : 0;
        return {
            summary: `Resolved to ${plural(count, 'resource instance')}.`,
            right: {
                title: 'Resolved configuration',
                content: (asJson ? JSON.stringify(data, null, 2) : toYaml(data)) + '\n',
                language: asJson ? 'json' : 'yaml',
            },
            hadErrors,
            messages,
            attention: 0,
        };
    }

    const flat = flattenResults(data.results);
    const header = `# dsc config ${operation === 'whatIf' ? 'set --what-if' : operation} — ${source}\n\n`;

    if (operation === 'export') {
        const config = isRecord(data.result) ? data.result : data;
        const count = isRecord(config) && Array.isArray(config.resources) ? config.resources.length : 0;
        return {
            summary: `Exported ${plural(count, 'resource instance')}.`,
            right: { title: 'Exported configuration', content: toYaml(config) + '\n' },
            hadErrors,
            messages,
            attention: 0,
        };
    }

    if (operation === 'get') {
        const body = flat.map(item => section(item.label, item.type, '', item.result.actualState)).join('\n');
        return {
            summary: `Read the current state of ${plural(flat.length, 'instance')}.`,
            right: { title: 'Current state', content: header + body },
            hadErrors,
            messages,
            attention: 0,
        };
    }

    if (operation === 'test') {
        let differing = 0;
        let left = header;
        let right = header;
        for (const item of flat) {
            const inDesiredState = item.result.inDesiredState === true;
            const differingProperties = strings(item.result.differingProperties);
            if (!inDesiredState) {
                differing++;
            }
            const note = inDesiredState
                ? 'in the desired state'
                : `NOT in the desired state${differingProperties.length > 0 ? `: ${differingProperties.join(', ')}` : ''}`;
            const desired = item.result.desiredState;
            // The actual state usually reports every property; compare only what the document asks for.
            const keys = new Set([...(isRecord(desired) ? Object.keys(desired) : []), ...differingProperties]);
            left += section(item.label, item.type, note, desired) + '\n';
            right += section(item.label, item.type, note, keys.size > 0 ? pick(item.result.actualState, keys) : item.result.actualState) + '\n';
        }
        return {
            summary: differing === 0
                ? `All ${plural(flat.length, 'instance')} are in the desired state.`
                : `${differing} of ${plural(flat.length, 'instance')} ${differing === 1 ? 'is' : 'are'} not in the desired state.`,
            left: { title: 'Desired state', content: left },
            right: { title: 'Actual state', content: right },
            hadErrors,
            messages,
            attention: differing,
        };
    }

    // set and what-if
    const whatIf = operation === 'whatIf';
    const comparable = flat.length > 0 && flat.every(item => 'beforeState' in item.result || 'afterState' in item.result);
    if (!comparable) {
        return {
            summary: whatIf ? 'What-if finished.' : 'Configuration applied.',
            right: { title: whatIf ? 'What-if result' : 'Set result', content: header + toYaml(data.results ?? data) + '\n' },
            hadErrors,
            messages,
            attention: 0,
        };
    }
    let changed = 0;
    let left = header;
    let right = header;
    for (const item of flat) {
        const changedProperties = strings(item.result.changedProperties);
        const didChange = changedProperties.length > 0;
        if (didChange) {
            changed++;
        }
        const note = didChange
            ? `${whatIf ? 'would change' : 'changed'}: ${changedProperties.join(', ')}`
            : whatIf ? 'no change needed' : 'unchanged';
        left += section(item.label, item.type, note, item.result.beforeState) + '\n';
        right += section(item.label, item.type, note, item.result.afterState) + '\n';
    }
    return {
        summary: whatIf
            ? changed === 0
                ? `No changes needed for ${plural(flat.length, 'instance')}.`
                : `${changed} of ${plural(flat.length, 'instance')} would change.`
            : `${changed} of ${plural(flat.length, 'instance')} changed.`,
        left: { title: whatIf ? 'Current state' : 'Before', content: left },
        right: { title: whatIf ? 'After (what-if)' : 'After', content: right },
        hadErrors,
        messages,
        attention: changed,
    };
}
