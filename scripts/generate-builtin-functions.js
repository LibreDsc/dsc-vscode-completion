#!/usr/bin/env node
// Copyright (c) LibreDsc.
// Licensed under the MIT License.

/**
 * Generates src/data/builtinFunctions.json from a clone of https://github.com/PowerShell/DSC.
 *
 * The extension asks the installed `dsc` for its functions (`dsc function list`) and only falls
 * back to this bundled list when that command is not available (DSC older than 3.2).
 *
 * Usage: node scripts/generate-builtin-functions.js <path-to-DSC-clone>
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const repo = process.argv[2];
if (!repo) {
    console.error('Usage: node scripts/generate-builtin-functions.js <path-to-DSC-clone>');
    process.exit(1);
}

const functionsDir = path.join(repo, 'lib', 'dsc-lib', 'src', 'functions');
const localePath = path.join(repo, 'lib', 'dsc-lib', 'locales', 'en-us.toml');
const outPath = path.join(__dirname, '..', 'src', 'data', 'builtinFunctions.json');

/** Minimal TOML reader: `[section]` headers and `key = "string"` pairs are all the locale file uses. */
function readLocale(file) {
    const result = {};
    let section = '';
    for (const rawLine of fs.readFileSync(file, 'utf-8').split(/\r?\n/)) {
        const line = rawLine.trim();
        const header = line.match(/^\[([^\]]+)\]$/);
        if (header) {
            section = header[1];
            continue;
        }
        const pair = line.match(/^([A-Za-z0-9_]+)\s*=\s*"((?:[^"\\]|\\.)*)"\s*$/);
        if (pair) {
            result[`${section}.${pair[1]}`] = pair[2].replace(/\\"/g, '"').replace(/\\\\/g, '\\');
        }
    }
    return result;
}

function variants(source, enumName) {
    const found = [];
    const pattern = new RegExp(`${enumName}::([A-Za-z]+)`, 'g');
    let match;
    while ((match = pattern.exec(source)) !== null) {
        found.push(match[1]);
    }
    return found;
}

/** Returns the text of the bracketed group that starts at the first `[` at or after `from`. */
function bracketGroup(source, from) {
    const start = source.indexOf('[', from);
    if (start < 0) {
        return undefined;
    }
    let depth = 0;
    for (let i = start; i < source.length; i++) {
        if (source[i] === '[') {
            depth++;
        } else if (source[i] === ']') {
            depth--;
            if (depth === 0) {
                return source.slice(start + 1, i);
            }
        }
    }
    return undefined;
}

function field(block, name) {
    const index = block.search(new RegExp(`\\b${name}\\s*:`));
    return index < 0 ? undefined : block.slice(index);
}

function localized(block, name, locale) {
    const text = field(block, name);
    if (!text) {
        return undefined;
    }
    const line = text.slice(0, text.indexOf('\n'));
    const key = line.match(/t!\("([^"]+)"/);
    if (key) {
        return locale[key[1]];
    }
    const literal = line.match(/"((?:[^"\\]|\\.)*)"/);
    return literal ? literal[1] : undefined;
}

function argCount(block, name) {
    const text = field(block, name);
    if (!text) {
        return 0;
    }
    const value = text.slice(text.indexOf(':') + 1, text.indexOf(',')).trim();
    return /MAX/.test(value) ? null : Number(value);
}

const locale = readLocale(localePath);
const functions = [];

for (const file of fs.readdirSync(functionsDir).sort()) {
    if (!file.endsWith('.rs')) {
        continue;
    }
    const source = fs.readFileSync(path.join(functionsDir, file), 'utf-8');
    const start = source.indexOf('FunctionMetadata {');
    if (start < 0 || /^(mod|user_function|lambda_helpers)\.rs$/.test(file)) {
        continue;
    }
    const block = source.slice(start, source.indexOf('\n    }', start));
    const name = (block.match(/name:\s*"([^"]+)"/) || [])[1];
    if (!name) {
        continue;
    }

    const ordered = [];
    const orderedField = field(block, 'accepted_arg_ordered_types');
    if (orderedField) {
        const outer = bracketGroup(orderedField, 0) || '';
        let cursor = 0;
        while (true) {
            const next = outer.indexOf('vec![', cursor);
            if (next < 0) {
                break;
            }
            const group = bracketGroup(outer, next) || '';
            ordered.push(variants(group, 'FunctionArgKind'));
            cursor = next + group.length + 5;
        }
    }

    const remainingField = field(block, 'remaining_arg_accepted_types');
    const remainingLine = remainingField ? remainingField.slice(0, remainingField.indexOf('\n')) : '';
    const returnField = field(block, 'return_types');

    const definition = {
        category: variants((field(block, 'category') || '').split('\n')[0], 'FunctionCategory'),
        name,
        description: localized(block, 'description', locale) || '',
        syntax: localized(block, 'syntax', locale) || `${name}()`,
        minArgs: argCount(block, 'min_args'),
        maxArgs: argCount(block, 'max_args'),
        acceptedArgOrderedTypes: ordered,
        returnTypes: variants(bracketGroup(returnField || '', 0) || '', 'FunctionArgKind'),
    };
    const constraints = localized(block, 'constraints', locale);
    if (constraints) {
        definition.constraints = constraints;
    }
    if (/Some\(/.test(remainingLine)) {
        definition.remainingArgAcceptedTypes = variants(remainingLine, 'FunctionArgKind');
    }
    functions.push(definition);
}

functions.sort((a, b) => a.name.localeCompare(b.name));

let revision = 'unknown';
try {
    revision = execFileSync('git', ['-C', repo, 'describe', '--tags', '--always'], { encoding: 'utf-8' }).trim();
} catch {
    // Not a git clone; leave the revision unknown.
}

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify({ generatedFrom: `PowerShell/DSC ${revision}`, functions }, null, 2) + '\n');
console.log(`Wrote ${functions.length} functions to ${path.relative(process.cwd(), outPath)}`);
