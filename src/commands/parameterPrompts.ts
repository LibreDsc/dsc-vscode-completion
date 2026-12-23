// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import * as vscode from 'vscode';
import { ParameterSpec, describeExpectedInput, isSecure, readParameterInput } from '../language/parameterInput';

interface Choice extends vscode.QuickPickItem {
    value: unknown;
}

/** The value that was entered, or nothing when the question was dismissed. */
type Answer = { value: unknown } | undefined;

function asText(value: unknown): string | undefined {
    if (value === undefined) {
        return undefined;
    }
    return typeof value === 'string' ? value : JSON.stringify(value);
}

async function pick(spec: ParameterSpec, title: string, values: unknown[], last: unknown): Promise<Answer> {
    const choices: Choice[] = values.map(value => ({
        label: String(value),
        description: value === last ? 'used last time' : undefined,
        value,
    }));
    // What was chosen last comes first, so that Enter takes it again.
    choices.sort((a, b) => Number(b.value === last) - Number(a.value === last));
    const choice = await vscode.window.showQuickPick(choices, {
        title,
        placeHolder: spec.description ?? `Select a value for '${spec.name}'`,
        ignoreFocusOut: true,
    });
    return choice ? { value: choice.value } : undefined;
}

async function type(spec: ParameterSpec, title: string, last: unknown): Promise<Answer> {
    // The placeholder goes away with the first character; the prompt keeps saying what is expected.
    const expected = describeExpectedInput(spec);
    const text = await vscode.window.showInputBox({
        title,
        prompt: spec.description ? `${spec.description.replace(/\.$/, '')}. ${expected}` : expected,
        placeHolder: expected,
        value: asText(last),
        password: isSecure(spec),
        ignoreFocusOut: true,
        validateInput: input => {
            const result = readParameterInput(spec, input);
            return 'error' in result ? result.error : undefined;
        },
    });
    if (text === undefined) {
        return undefined;
    }
    const result = readParameterInput(spec, text);
    return 'error' in result ? undefined : { value: result.value };
}

/**
 * Asks for the value of every parameter in `specs`, one after the other: a pick list where the
 * values are known, a masked box for a secure parameter, a box otherwise. Undefined when one of
 * the questions is dismissed, which calls the whole thing off.
 *
 * @param remembered What was entered before for this document, offered again and updated. A secure
 * value is never put there.
 */
export async function askForParameters(specs: ParameterSpec[], remembered: Map<string, unknown>): Promise<Record<string, unknown> | undefined> {
    const values: Record<string, unknown> = {};
    for (const [index, spec] of specs.entries()) {
        const title = `Parameter '${spec.name}'${specs.length > 1 ? ` (${index + 1} of ${specs.length})` : ''}`;
        const last = remembered.get(spec.name);
        let answer: Answer;
        if (spec.allowedValues) {
            answer = await pick(spec, title, spec.allowedValues, last);
        } else if (spec.type === 'bool') {
            answer = await pick(spec, title, [true, false], last);
        } else {
            answer = await type(spec, title, last);
        }
        if (!answer) {
            return undefined;
        }
        values[spec.name] = answer.value;
        if (!isSecure(spec)) {
            remembered.set(spec.name, answer.value);
        }
    }
    return values;
}
