// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import { stringify } from 'yaml';
import { JsonSchema } from '../types';
import { extractProperties } from '../schemaUtils';
import { TextEditSpec } from './diagnostics';
import { InstanceInfo } from './docModel';
import { Node, ParsedDocument, isMap, isPair, rangeOf, toValue } from './yamlDoc';

function eolOf(text: string): string {
    return text.includes('\r\n') ? '\r\n' : '\n';
}

/**
 * Builds a configuration document that contains a single instance of the given document, so that
 * its state can be read on its own. Parameters, variables and user functions are kept because the
 * instance may use them; `dependsOn` is dropped because the instances it names are not included.
 */
export function buildSingleInstanceConfig(parsed: ParsedDocument, instance: InstanceInfo): string | undefined {
    const root = toValue(parsed, parsed.doc.contents);
    const value = toValue(parsed, instance.map);
    if (!root || typeof root !== 'object' || !value || typeof value !== 'object') {
        return undefined;
    }
    const source = root as Record<string, unknown>;
    const { dependsOn: _dependsOn, ...single } = value as Record<string, unknown>;
    const config: Record<string, unknown> = {
        $schema: source.$schema ?? 'https://aka.ms/dsc/schemas/v3/bundled/config/document.json',
    };
    for (const key of ['directives', 'parameters', 'variables', 'functions']) {
        if (source[key] !== undefined) {
            config[key] = source[key];
        }
    }
    config.resources = [single];
    return JSON.stringify(config);
}

/**
 * Reduces the state a resource reported to the properties worth writing back into a document:
 * read-only properties and DSC's own result properties (`_inDesiredState`, `_metadata`, ...) go.
 */
export function writableState(state: unknown, schema: JsonSchema | undefined): Record<string, unknown> {
    if (!state || typeof state !== 'object' || Array.isArray(state)) {
        return {};
    }
    const writable = schema ? new Set(extractProperties(schema).map(prop => prop.name)) : undefined;
    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(state as Record<string, unknown>)) {
        if (key.startsWith('$') || (key.startsWith('_') && key !== '_exist')) {
            continue;
        }
        if (writable && writable.size > 0 && !writable.has(key)) {
            continue;
        }
        result[key] = value;
    }
    return result;
}

function indentLines(lines: string[], indent: string, eol: string, indentFirst: boolean): string {
    return lines.map((line, index) => (index === 0 && !indentFirst ? line : indent + line)).join(eol);
}

/** The edit that makes `properties` of an instance equal to the given values. */
export function buildPropertiesEdit(parsed: ParsedDocument, instance: InstanceInfo, properties: Record<string, unknown>): TextEditSpec | undefined {
    const eol = eolOf(parsed.text);
    const lines = parsed.lines;
    const pairs = instance.map.items.filter(isPair);
    const firstKey = rangeOf(pairs[0]?.key as Node | undefined);
    if (!firstKey) {
        return undefined;
    }
    const keyColumn = lines.positionAt(firstKey.start).character;
    const pair = instance.propertiesPair;
    const empty = Object.keys(properties).length === 0;

    if (parsed.isJson || instance.map.flow) {
        const lineIndent = (lines.lineText(lines.positionAt(firstKey.start).line).match(/^\s*/) ?? [''])[0];
        const unit = parsed.text.includes('\t') ? '\t' : '  ';
        const json = JSON.stringify(properties, null, unit).split('\n');
        const text = indentLines(json, lineIndent, eol, false);
        const valueRange = pair ? rangeOf(pair.value as Node | undefined) : undefined;
        if (pair && valueRange) {
            return { ...valueRange, newText: text };
        }
        const last = pairs[pairs.length - 1];
        const lastRange = rangeOf((last.value ?? last.key) as Node | undefined) ?? firstKey;
        return { start: lastRange.end, end: lastRange.end, newText: `,${eol}${lineIndent}"properties": ${text}` };
    }

    const yamlLines = empty
        ? ['{}']
        : stringify(properties, { indent: 2, lineWidth: 0 }).replace(/\s+$/, '').split('\n');
    const childIndent = ' '.repeat(keyColumn + 2);

    if (pair) {
        const keyRange = rangeOf(pair.key as Node | undefined);
        const valueRange = rangeOf(pair.value as Node | undefined);
        if (!keyRange) {
            return undefined;
        }
        if (!empty && valueRange && isMap(pair.value) && !pair.value.flow) {
            // Replace the block below `properties:`; the range starts at the first child key.
            const column = lines.positionAt(valueRange.start).character;
            return { ...valueRange, newText: indentLines(yamlLines, ' '.repeat(column), eol, false) };
        }
        const end = valueRange ? valueRange.end : lines.lineEnd(lines.positionAt(keyRange.end).line);
        const body = empty ? ': {}' : `:${eol}${indentLines(yamlLines, childIndent, eol, true)}`;
        return { start: keyRange.end, end, newText: body };
    }

    const last = pairs[pairs.length - 1];
    const lastRange = rangeOf((last.value ?? last.key) as Node | undefined) ?? firstKey;
    const insertAt = lines.lineEnd(lines.positionAt(Math.max(lastRange.start, lastRange.end - 1)).line);
    const indent = ' '.repeat(keyColumn);
    const body = empty ? ' {}' : `${eol}${indentLines(yamlLines, childIndent, eol, true)}`;
    return { start: insertAt, end: insertAt, newText: `${eol}${indent}properties:${body}` };
}
