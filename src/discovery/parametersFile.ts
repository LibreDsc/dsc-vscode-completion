// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import * as fs from 'fs';
import * as path from 'path';
import { parse, toValue } from '../language/yamlDoc';
import { parameterFileCandidates } from './parsers';

/** The parameters file that sits next to a configuration document, if there is one. */
export function findParametersFile(documentPath: string): string | undefined {
    const directory = path.dirname(documentPath);
    for (const candidate of parameterFileCandidates(path.basename(documentPath))) {
        const filePath = path.join(directory, candidate);
        if (fs.existsSync(filePath)) {
            return filePath;
        }
    }
    return undefined;
}

/** The values a parameters file sets, by parameter name. Undefined when the file can't be read that way. */
export async function readParameterValues(filePath: string): Promise<Record<string, unknown> | undefined> {
    const text = await fs.promises.readFile(filePath, 'utf-8');
    const parsed = parse(text, /\.json$/i.test(filePath));
    const content = toValue(parsed, parsed.doc.contents);
    const values = content && typeof content === 'object' ? (content as { parameters?: unknown }).parameters : undefined;
    return values && typeof values === 'object' && !Array.isArray(values) ? (values as Record<string, unknown>) : undefined;
}
