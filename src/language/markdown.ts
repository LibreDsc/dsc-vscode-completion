// Copyright (c) LibreDsc.
// Licensed under the MIT License.

/** Takes the emphasis, links and escapes out of a piece of a line that isn't code. */
function plainInline(text: string): string {
    return text
        // [text](address) keeps both, unless they say the same.
        .replace(/!?\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_match, label: string, address: string) =>
            !label || label === address ? address : `${label} (${address})`)
        .replace(/\*\*(?=\S)(.+?)(?<=\S)\*\*/g, '$1')
        .replace(/__(?=\S)(.+?)(?<=\S)__/g, '$1')
        .replace(/(?<![\w*\\])\*(?=[^\s*])(.+?)(?<=[^\s*\\])\*(?![\w*])/g, '$1')
        .replace(/(?<![\w_\\])_(?=[^\s_])(.+?)(?<=[^\s_\\])_(?![\w_])/g, '$1')
        .replace(/\\([\\`*_{}[\]()#+\-.!|<>])/g, '$1');
}

/**
 * Turns the Markdown this extension writes into text that reads well as it is, for a client that
 * doesn't show Markdown: the marks for bold, italic and code go, a link keeps its address, and a
 * line between two parts becomes an empty line. What is inside code is left alone.
 */
export function markdownToPlainText(markdown: string): string {
    const lines: string[] = [];
    let fenced = false;
    for (const line of markdown.split(/\r?\n/)) {
        if (/^\s*(```|~~~)/.test(line)) {
            fenced = !fenced;
            continue;
        }
        if (fenced) {
            lines.push(line);
            continue;
        }
        if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
            // A horizontal rule.
            lines.push('');
            continue;
        }
        const text = line.replace(/^(\s*)#{1,6}\s+/, '$1');
        // Every second part of a line that is split at backticks is code.
        lines.push(text.split('`').map((part, index) => index % 2 === 1 ? part : plainInline(part)).join(''));
    }
    return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
