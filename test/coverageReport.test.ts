// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import * as assert from 'assert';
import { createRequire } from 'module';
import * as path from 'path';
import { describe, it } from 'mocha';

type Coverage = Map<string, Map<number, number>>;

interface ChangedFile {
    file: string;
    total: number;
    covered: number;
    uncovered: number[];
}

interface Changed {
    files: ChangedFile[];
    outOfReach: { file: string; total: number }[];
    total: number;
    covered: number;
    percentage: number;
}

interface Full {
    total: number;
    covered: number;
    percentage: number;
}

interface CoverageReport {
    parseLcov(text: string): Coverage;
    mergeCoverage(reports: Coverage[]): Coverage;
    parseDiff(text: string): Map<string, number[]>;
    changedCoverage(coverage: Coverage, changed: Map<string, number[]>, isOutOfReach?: (file: string) => boolean): Changed;
    fullCoverage(coverage: Coverage): Full;
    lineRanges(lines: number[], limit?: number): string;
    needsVsCode(source: string): boolean;
    renderComment(input: { changed: Changed; full: Full; threshold?: number; runs?: number }): string;
}

// The script is what CI runs to write the coverage comment on a pull request. The tests are started
// in the root of the repository; `npm run test:unit` finds them from there too.
const report = createRequire(path.join(process.cwd(), 'package.json'))('./scripts/coverage-report.js') as CoverageReport;

/** A report with one record per file: the line numbers and how often each ran. */
function lcov(files: Record<string, Record<number, number>>, separator = '/'): string {
    return Object.entries(files).map(([file, lines]) => [
        'TN:',
        `SF:${file.split('/').join(separator)}`,
        ...Object.entries(lines).map(([line, hits]) => `DA:${line},${hits}`),
        `LF:${Object.keys(lines).length}`,
        'end_of_record',
    ].join('\n')).join('\n') + '\n';
}

const DIFF = `diff --git a/src/language/text.ts b/src/language/text.ts
index 1111111..2222222 100644
--- a/src/language/text.ts
+++ b/src/language/text.ts
@@ -3 +3 @@ export function first() {
-    return 1;
+    return 2;
@@ -10,0 +11,3 @@ export function second() {
+    const a = 1;
+    const b = 2;
+    return a + b;
@@ -20,2 +22,0 @@ export function third() {
-    gone();
-    gone();
diff --git a/src/removed.ts b/src/removed.ts
deleted file mode 100644
--- a/src/removed.ts
+++ /dev/null
@@ -1,2 +0,0 @@
-export const removed = 1;
-export const also = 2;
diff --git a/src/extension.ts b/src/extension.ts
new file mode 100644
--- /dev/null
+++ b/src/extension.ts
@@ -0,0 +1,2 @@
+import * as vscode from 'vscode';
+export const activate = (): void => undefined;
`;

describe('The coverage report for a pull request', () => {
    it('reads how often each line ran, with the paths the way git writes them', () => {
        const coverage = report.parseLcov(lcov({ 'src/language/text.ts': { 1: 4, 2: 0 } }, '\\').replace(/\n/g, '\r\n'));
        assert.deepStrictEqual([...coverage.keys()], ['src/language/text.ts']);
        assert.deepStrictEqual([...coverage.get('src/language/text.ts')!], [[1, 4], [2, 0]]);
    });

    it('counts a line as covered when any of the runs reached it', () => {
        const linux = report.parseLcov(lcov({ 'src/a.ts': { 1: 1, 2: 0, 3: 0 } }));
        const windows = report.parseLcov(lcov({ 'src/a.ts': { 1: 0, 2: 3, 3: 0 }, 'src/b.ts': { 1: 1 } }, '\\'));
        const merged = report.mergeCoverage([linux, windows]);
        assert.deepStrictEqual([...merged.get('src/a.ts')!], [[1, 1], [2, 3], [3, 0]]);
        assert.deepStrictEqual([...merged.get('src/b.ts')!], [[1, 1]]);
    });

    it('finds the lines a diff adds or changes, and none for what it removes', () => {
        const changed = report.parseDiff(DIFF);
        assert.deepStrictEqual([...changed], [
            ['src/language/text.ts', [3, 11, 12, 13]],
            ['src/extension.ts', [1, 2]],
        ]);
    });

    it('works out what the tests run of the changed lines', () => {
        const coverage = report.parseLcov(lcov({
            'src/language/text.ts': { 3: 2, 11: 1, 12: 0, 13: 0, 40: 0 },
            'src/extension.ts': { 1: 0, 2: 0 },
            'src/untouched.ts': { 1: 0 },
        }));
        const changed = report.changedCoverage(coverage, report.parseDiff(DIFF));
        assert.deepStrictEqual(changed.files, [
            { file: 'src/extension.ts', total: 2, covered: 0, uncovered: [1, 2] },
            { file: 'src/language/text.ts', total: 4, covered: 2, uncovered: [12, 13] },
        ]);
        assert.deepStrictEqual([changed.total, changed.covered, changed.percentage], [6, 2, 33.33]);
    });

    it('lists the files the tests cannot load, and leaves them out of the number', () => {
        const coverage = report.parseLcov(lcov({
            'src/language/text.ts': { 3: 2, 11: 1, 12: 1, 13: 0 },
            'src/extension.ts': { 1: 0, 2: 0 },
        }));
        const changed = report.changedCoverage(coverage, report.parseDiff(DIFF), file => file === 'src/extension.ts');
        assert.deepStrictEqual(changed.files.map(entry => entry.file), ['src/language/text.ts']);
        assert.deepStrictEqual(changed.outOfReach, [{ file: 'src/extension.ts', total: 2 }]);
        assert.deepStrictEqual([changed.total, changed.covered, changed.percentage], [4, 3, 75]);
    });

    it('only counts the code that is measured', () => {
        const coverage = report.parseLcov(lcov({ 'test/a.test.ts': { 1: 0 }, 'scripts/b.js': { 1: 0 }, 'src/c.d.ts': { 1: 0 }, 'src/d.ts': { 1: 1, 2: 0 } }));
        const everything = new Map([...coverage.keys()].map(file => [file, [1, 2]] as [string, number[]]));
        assert.deepStrictEqual(report.changedCoverage(coverage, everything).files.map(entry => entry.file), ['src/d.ts']);
        assert.deepStrictEqual(report.fullCoverage(coverage), { total: 2, covered: 1, percentage: 50 });
        // A changed line that is in no report, or a pull request without changes, is nothing to hold against it.
        assert.strictEqual(report.changedCoverage(coverage, new Map([['src/d.ts', [9]]])).percentage, 100);
        assert.strictEqual(report.changedCoverage(coverage, new Map()).total, 0);
    });

    it('recognises a file that only runs inside VS Code', () => {
        assert.ok(report.needsVsCode("import * as vscode from 'vscode';\n"));
        assert.ok(report.needsVsCode('import { window } from "vscode";\n'));
        assert.ok(report.needsVsCode("const vscode = require('vscode');\n"));
        assert.ok(!report.needsVsCode("import { URI } from 'vscode-uri';\nimport { Hover } from 'vscode-languageserver';\n"));
    });

    it('writes line numbers the short way', () => {
        assert.strictEqual(report.lineRanges([9, 3, 8, 7, 14, 3]), '3, 7-9, 14');
        assert.strictEqual(report.lineRanges([1, 3, 5, 7], 2), '1, 3 and 2 more');
        assert.strictEqual(report.lineRanges([]), '');
    });

    it('writes the comment', () => {
        const changed: Changed = {
            files: [
                { file: 'src/a.ts', total: 10, covered: 10, uncovered: [] },
                { file: 'src/b.ts', total: 10, covered: 4, uncovered: [2, 3, 4, 9, 20, 21] },
            ],
            outOfReach: [{ file: 'src/extension.ts', total: 7 }],
            total: 20,
            covered: 14,
            percentage: 70,
        };
        const full: Full = { total: 200, covered: 150, percentage: 75 };
        const comment = report.renderComment({ changed, full, threshold: 70, runs: 2 });
        assert.ok(comment.startsWith('## Test coverage\n'));
        assert.ok(comment.includes('**Changed lines: 70%**, the build asks for 70%.'));
        assert.ok(comment.includes('The tests run 14 of the 20 lines that this pull request adds or changes in `src`.'));
        assert.ok(comment.includes('| `src/a.ts` | 10 | 10 |  |'));
        assert.ok(comment.includes('| `src/b.ts` | 10 | 4 | lines 2-4, 9, 20-21 |'));
        assert.ok(comment.includes("these files only run inside VS Code, where the unit tests don't run"));
        assert.ok(comment.includes('| `src/extension.ts` | 7 |'));
        assert.ok(comment.includes('**All of `src`: 75%**, 150 of 200 lines.'));
        assert.ok(comment.includes('on any of the systems CI runs on'));

        const low = report.renderComment({ changed: { ...changed, percentage: 69.9 }, full, threshold: 70 });
        assert.ok(low.includes('**Changed lines: 69.9%**, **under the 70% the build asks for**.'));
        assert.ok(low.includes('on the system CI runs on'));
    });

    it('says so when a pull request changes nothing that is measured', () => {
        const nothing: Changed = { files: [], outOfReach: [], total: 0, covered: 0, percentage: 100 };
        const comment = report.renderComment({ changed: nothing, full: { total: 200, covered: 150, percentage: 75 } });
        assert.ok(comment.includes('This pull request changes no lines in `src` that the unit tests can reach.'));
        assert.ok(!comment.includes('Changed lines:'));
        assert.ok(comment.includes('**All of `src`: 75%**'));
    });
});
