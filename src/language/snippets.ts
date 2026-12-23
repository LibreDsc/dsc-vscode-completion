// Copyright (c) LibreDsc.
// Licensed under the MIT License.

/**
 * Turns a snippet into the text it inserts when nothing is filled in: tab stops disappear, a
 * placeholder becomes its default text and a choice becomes its first option. This is what a
 * client that can't insert snippets is given.
 */
export function snippetToPlainText(snippet: string): string {
    let text = '';
    let index = 0;

    /** Reads up to one of `stops` that isn't escaped, and takes the escapes out. */
    const readUntil = (stops: string, escapable: string): string => {
        let value = '';
        while (index < snippet.length && !stops.includes(snippet[index])) {
            if (snippet[index] === '\\' && index + 1 < snippet.length && escapable.includes(snippet[index + 1])) {
                index++;
            }
            value += snippet[index++];
        }
        return value;
    };

    while (index < snippet.length) {
        const char = snippet[index];
        if (char === '\\' && index + 1 < snippet.length && '\\$}'.includes(snippet[index + 1])) {
            text += snippet[index + 1];
            index += 2;
            continue;
        }
        if (char === '$') {
            const tabStop = /^\$\d+/.exec(snippet.slice(index));
            if (tabStop) {
                index += tabStop[0].length;
                continue;
            }
            const open = /^\$\{\d+/.exec(snippet.slice(index));
            if (open) {
                const start = index;
                index += open[0].length;
                const kind = snippet[index];
                if (kind === '}') {
                    index++;
                    continue;
                }
                if (kind === ':') {
                    index++;
                    const fallback = readUntil('}', '\\$}');
                    index++;
                    text += fallback;
                    continue;
                }
                if (kind === '|') {
                    index++;
                    const first = readUntil(',|', '\\$},|');
                    // Skip the other options and the closing `|}`.
                    while (index < snippet.length && snippet[index] !== '|') {
                        index++;
                        readUntil(',|', '\\$},|');
                    }
                    index += 2;
                    text += first;
                    continue;
                }
                // Not a form this extension writes; leave it as it is.
                index = start;
            }
        }
        text += char;
        index++;
    }
    return text;
}
