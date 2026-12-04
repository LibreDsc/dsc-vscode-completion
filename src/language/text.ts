// Copyright (c) LibreDsc.
// Licensed under the MIT License.

export interface Position {
    line: number;
    character: number;
}

/** Converts between offsets and line/character positions, like a VS Code TextDocument does. */
export class LineIndex {
    private readonly starts: number[] = [0];

    constructor(readonly text: string) {
        for (let i = 0; i < text.length; i++) {
            const code = text.charCodeAt(i);
            if (code === 13 /* \r */) {
                if (text.charCodeAt(i + 1) === 10) {
                    i++;
                }
                this.starts.push(i + 1);
            } else if (code === 10 /* \n */) {
                this.starts.push(i + 1);
            }
        }
    }

    get lineCount(): number {
        return this.starts.length;
    }

    lineStart(line: number): number {
        return this.starts[Math.max(0, Math.min(line, this.starts.length - 1))];
    }

    /** End of the line, excluding the line terminator. */
    lineEnd(line: number): number {
        const next = line + 1 < this.starts.length ? this.starts[line + 1] : this.text.length;
        let end = next;
        while (end > this.lineStart(line) && (this.text[end - 1] === '\n' || this.text[end - 1] === '\r')) {
            end--;
        }
        return end;
    }

    lineText(line: number): string {
        return this.text.slice(this.lineStart(line), this.lineEnd(line));
    }

    offsetAt(position: Position): number {
        const start = this.lineStart(position.line);
        return Math.max(start, Math.min(start + position.character, this.lineEnd(position.line)));
    }

    positionAt(offset: number): Position {
        const clamped = Math.max(0, Math.min(offset, this.text.length));
        let low = 0;
        let high = this.starts.length - 1;
        while (low < high) {
            const mid = (low + high + 1) >> 1;
            if (this.starts[mid] <= clamped) {
                low = mid;
            } else {
                high = mid - 1;
            }
        }
        return { line: low, character: clamped - this.starts[low] };
    }
}
