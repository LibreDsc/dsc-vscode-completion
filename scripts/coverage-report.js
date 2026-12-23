// Copyright (c) LibreDsc.
// Licensed under the MIT License.

// Works out what a pull request does to the test coverage, for the comment CI leaves on it.
//
// It reports two numbers:
//
//   - Changed lines: of the lines in src that the pull request adds or changes, the share that the
//     tests run. The coverage of every run that is passed in counts, so a line that only runs on
//     Windows is covered when the tests on Windows reach it.
//   - All of src: the share of all lines the tests run, from one run.
//
// A file that imports 'vscode' only runs inside VS Code, where the unit tests don't run. Its lines
// are listed, and left out of the first number: no test could have covered them.
//
//   node scripts/coverage-report.js --base <commit> --lcov coverage/lcov.info
//
//   --base <commit>     What the pull request is compared with. Required.
//   --head <commit>     The commit that was tested. Defaults to HEAD.
//   --lcov <file>       A coverage report of the tested commit. Repeat it for more than one run.
//   --full <file>       The report that "all of src" is read from. Defaults to the first --lcov.
//   --threshold <n>     The share of changed lines the build asks for. Defaults to 70.
//   --out <file>        Where the comment is written, as Markdown. Defaults to standard output.
//
// In GitHub Actions the numbers are also written to the outputs of the step, and the comment to the
// summary of the job. The script itself never fails on a low number: the workflow decides that, so
// that the comment is on the pull request before the job turns red.

'use strict';

const { execFileSync } = require('child_process');
const fs = require('fs');

const DEFAULT_THRESHOLD = 70;
/** How many stretches of uncovered lines the comment lists for a file before it says "and more". */
const MAX_RANGES = 12;

/** Paths are compared the way git writes them, whatever system wrote the report. */
function normalizePath(file) {
    return file.replace(/\\/g, '/').replace(/^\.\//, '');
}

/** Whether a source file can only run inside VS Code. */
function needsVsCode(source) {
    return /\bfrom\s+['"]vscode['"]|\brequire\(\s*['"]vscode['"]\s*\)/.test(source);
}

/** Only the code of the extension and the server counts: that is what c8 measures. */
function isMeasured(file) {
    return file.startsWith('src/') && file.endsWith('.ts') && !file.endsWith('.d.ts');
}

/**
 * Reads a coverage report in the LCOV format.
 * @returns {Map<string, Map<number, number>>} For every file, how often each of its lines ran.
 */
function parseLcov(text) {
    const coverage = new Map();
    let lines;
    for (const record of text.split(/\r?\n/)) {
        if (record.startsWith('SF:')) {
            const file = normalizePath(record.slice(3).trim());
            lines = coverage.get(file) ?? new Map();
            coverage.set(file, lines);
        } else if (record.startsWith('DA:') && lines) {
            const [line, hits] = record.slice(3).split(',');
            const number = Number(line);
            if (Number.isInteger(number)) {
                lines.set(number, (lines.get(number) ?? 0) + (Number(hits) || 0));
            }
        } else if (record === 'end_of_record') {
            lines = undefined;
        }
    }
    return coverage;
}

/** Adds up reports of the same commit: a line is covered when any of the runs reached it. */
function mergeCoverage(reports) {
    const merged = new Map();
    for (const report of reports) {
        for (const [file, lines] of report) {
            const target = merged.get(file) ?? new Map();
            merged.set(file, target);
            for (const [line, hits] of lines) {
                target.set(line, (target.get(line) ?? 0) + hits);
            }
        }
    }
    return merged;
}

/**
 * Reads the output of `git diff --unified=0`.
 * @returns {Map<string, number[]>} For every file, the lines the newer commit adds or changes.
 */
function parseDiff(text) {
    const changed = new Map();
    let lines;
    for (const record of text.split(/\r?\n/)) {
        if (record.startsWith('+++ ')) {
            const target = record.slice(4).trim();
            // A deleted file has /dev/null here, and no lines of its own in the newer commit.
            lines = undefined;
            if (target !== '/dev/null') {
                const file = normalizePath(target.replace(/^"?b\//, '').replace(/"$/, ''));
                lines = changed.get(file) ?? [];
                changed.set(file, lines);
            }
            continue;
        }
        const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(record);
        if (hunk && lines) {
            const start = Number(hunk[1]);
            const count = hunk[2] === undefined ? 1 : Number(hunk[2]);
            for (let line = start; line < start + count; line++) {
                lines.push(line);
            }
        }
    }
    return changed;
}

function percentage(covered, total) {
    return total === 0 ? 100 : Math.round((covered / total) * 10000) / 100;
}

/**
 * What the tests run of the lines a pull request adds or changes.
 * @param {(file: string) => boolean} [isOutOfReach] Tells which files the tests can't load at all.
 * Their lines are reported, and don't count.
 */
function changedCoverage(coverage, changed, isOutOfReach = () => false) {
    const files = [];
    const outOfReach = [];
    for (const [file, lines] of changed) {
        const hits = coverage.get(file);
        if (!isMeasured(file) || !hits) {
            continue;
        }
        const measured = lines.filter(line => hits.has(line));
        if (measured.length === 0) {
            continue;
        }
        if (isOutOfReach(file)) {
            outOfReach.push({ file, total: measured.length });
            continue;
        }
        const uncovered = measured.filter(line => hits.get(line) === 0);
        files.push({ file, total: measured.length, covered: measured.length - uncovered.length, uncovered });
    }
    files.sort((a, b) => a.file.localeCompare(b.file));
    outOfReach.sort((a, b) => a.file.localeCompare(b.file));
    const total = files.reduce((sum, entry) => sum + entry.total, 0);
    const covered = files.reduce((sum, entry) => sum + entry.covered, 0);
    return { files, outOfReach, total, covered, percentage: percentage(covered, total) };
}

/** What the tests run of everything that is measured. */
function fullCoverage(coverage) {
    let total = 0;
    let covered = 0;
    for (const [file, lines] of coverage) {
        if (!isMeasured(file)) {
            continue;
        }
        for (const hits of lines.values()) {
            total++;
            covered += hits > 0 ? 1 : 0;
        }
    }
    return { total, covered, percentage: percentage(covered, total) };
}

/** Writes line numbers the short way: 3, 7-9, 14. */
function lineRanges(lines, limit = MAX_RANGES) {
    const sorted = [...new Set(lines)].sort((a, b) => a - b);
    const ranges = [];
    for (let index = 0; index < sorted.length; index++) {
        const start = sorted[index];
        while (index + 1 < sorted.length && sorted[index + 1] === sorted[index] + 1) {
            index++;
        }
        ranges.push(start === sorted[index] ? `${start}` : `${start}-${sorted[index]}`);
    }
    return ranges.length > limit ? `${ranges.slice(0, limit).join(', ')} and ${ranges.length - limit} more` : ranges.join(', ');
}

const lineCount = count => `${count} ${count === 1 ? 'line' : 'lines'}`;

/** The comment for the pull request, as Markdown. */
function renderComment({ changed, full, threshold = DEFAULT_THRESHOLD, runs = 1 }) {
    const out = ['## Test coverage', ''];
    if (changed.total === 0) {
        out.push('This pull request changes no lines in `src` that the unit tests can reach.');
    } else {
        const verdict = changed.percentage >= threshold ? `the build asks for ${threshold}%` : `**under the ${threshold}% the build asks for**`;
        out.push(
            `**Changed lines: ${changed.percentage}%**, ${verdict}.`,
            '',
            `The tests run ${changed.covered} of the ${lineCount(changed.total)} that this pull request adds or changes in \`src\`.`,
            '',
            '| File | Changed | Covered | Not covered |',
            '|------|--------:|--------:|-------------|',
        );
        for (const entry of changed.files) {
            const missing = entry.uncovered.length === 0 ? '' : `${entry.uncovered.length === 1 ? 'line' : 'lines'} ${lineRanges(entry.uncovered)}`;
            out.push(`| \`${entry.file}\` | ${entry.total} | ${entry.covered} | ${missing} |`);
        }
    }
    if (changed.outOfReach?.length > 0) {
        out.push(
            '',
            'Not counted, because these files only run inside VS Code, where the unit tests don\'t run:',
            '',
            '| File | Changed |',
            '|------|--------:|',
            ...changed.outOfReach.map(entry => `| \`${entry.file}\` | ${entry.total} |`),
        );
    }
    out.push(
        '',
        `**All of \`src\`: ${full.percentage}%**, ${full.covered} of ${lineCount(full.total)}.`,
        '',
        `<sub>Changed lines counts a line as covered when the tests reach it on ${runs > 1 ? 'any of the systems CI runs on' : 'the system CI runs on'}. `
            + 'All of `src` is one run, and it includes the files that no test loads.</sub>',
        '',
    );
    return out.join('\n');
}

function parseArguments(argv) {
    const options = { lcov: [], head: 'HEAD', threshold: DEFAULT_THRESHOLD };
    for (let index = 0; index < argv.length; index += 2) {
        const name = argv[index];
        const value = argv[index + 1];
        if (value === undefined || !['--base', '--head', '--lcov', '--full', '--threshold', '--out'].includes(name)) {
            throw new Error(`Unknown or incomplete option '${name}'. See the top of scripts/coverage-report.js.`);
        }
        if (name === '--lcov') {
            options.lcov.push(value);
        } else if (name === '--threshold') {
            options.threshold = Number(value);
        } else {
            options[name.slice(2)] = value;
        }
    }
    if (!options.base || options.lcov.length === 0 || !Number.isFinite(options.threshold)) {
        throw new Error('Pass --base <commit> and at least one --lcov <file>; --threshold takes a number.');
    }
    return options;
}

function main(argv) {
    const options = parseArguments(argv);
    const reports = options.lcov.map(file => parseLcov(fs.readFileSync(file, 'utf-8')));
    const fullReport = options.full ? parseLcov(fs.readFileSync(options.full, 'utf-8')) : reports[0];

    const diff = execFileSync(
        'git',
        ['diff', '--unified=0', '--no-color', '--no-ext-diff', '--diff-filter=ACMR', options.base, options.head, '--', 'src'],
        { encoding: 'utf-8', maxBuffer: 256 * 1024 * 1024 },
    );
    // The checkout is the commit that was tested, so the files on disk are the ones that were measured.
    const outOfReach = file => fs.existsSync(file) && needsVsCode(fs.readFileSync(file, 'utf-8'));
    const changed = changedCoverage(mergeCoverage(reports), parseDiff(diff), outOfReach);
    const full = fullCoverage(fullReport);
    const comment = renderComment({ changed, full, threshold: options.threshold, runs: reports.length });

    if (options.out) {
        fs.writeFileSync(options.out, comment);
    } else {
        process.stdout.write(comment);
    }
    if (process.env.GITHUB_STEP_SUMMARY) {
        fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, comment);
    }
    if (process.env.GITHUB_OUTPUT) {
        const outputs = {
            changed_lines: changed.total,
            changed_percentage: changed.percentage,
            full_percentage: full.percentage,
            below_threshold: changed.total > 0 && changed.percentage < options.threshold,
        };
        fs.appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(outputs).map(([name, value]) => `${name}=${value}\n`).join(''));
    }
}

module.exports = { changedCoverage, fullCoverage, lineRanges, mergeCoverage, needsVsCode, parseDiff, parseLcov, renderComment };

if (require.main === module) {
    try {
        main(process.argv.slice(2));
    } catch (error) {
        console.error(error instanceof Error ? error.message : error);
        process.exit(1);
    }
}
