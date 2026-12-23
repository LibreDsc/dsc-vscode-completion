// Copyright (c) LibreDsc.
// Licensed under the MIT License.

/**
 * Versions and version requirements, read the way dsc reads them. dsc leaves both to the `semver`
 * crate of Rust, so the rules here are the rules of that crate and not those of npm: `1.2` alone
 * means `^1.2`, comparators are separated by commas, and a pre-release only meets a requirement
 * that names a pre-release of the same version.
 */

export interface SemanticVersion {
    major: number;
    minor: number;
    patch: number;
    /** The part behind the hyphen, without it. Empty for a release. */
    prerelease: string;
}

type Operator = '=' | '>' | '>=' | '<' | '<=' | '~' | '^';

interface Comparator {
    operator: Operator;
    major: number;
    /** Undefined when left out or a wildcard, and then `patch` is as well. */
    minor?: number;
    patch?: number;
    prerelease: string;
}

/** The comparators a version has to meet, all of them. None at all for `*`. */
export type SemanticRequirement = Comparator[];

const NUMBER = '(0|[1-9]\\d*)';
const IDENTIFIERS = '[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*';
const VERSION = new RegExp(`^${NUMBER}\\.${NUMBER}\\.${NUMBER}(?:-(${IDENTIFIERS}))?(?:\\+${IDENTIFIERS})?$`);
const PART = `(?:${NUMBER}|[*xX])`;
const COMPARATOR = new RegExp(`^(>=|<=|>|<|=|~|\\^)? *${NUMBER}(?:\\.${PART}(?:\\.${PART})?)?(?:-(${IDENTIFIERS}))?(?:\\+${IDENTIFIERS})?$`);
/** A resource version that is a date, such as `2026-02-03` or `2026-11-27-preview`. */
const DATE_LIKE = /^\d+-\d+/;

/** A numeric pre-release identifier has no leading zero, like the numbers of the version itself. */
function validPrerelease(prerelease: string): boolean {
    return prerelease.split('.').every(identifier => !/^0\d+$/.test(identifier));
}

/** Reads `1.2.3` or `1.2.3-preview.4`. Build metadata (`+...`) is allowed and has no meaning. */
export function parseSemanticVersion(text: string): SemanticVersion | undefined {
    const match = VERSION.exec(text.trim());
    if (!match || !validPrerelease(match[4] ?? '')) {
        return undefined;
    }
    return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]), prerelease: match[4] ?? '' };
}

/**
 * Reads a requirement such as `>=1.2.0`, `^1.2`, `=1.0.0` or `>=1.0.0, <2.0.0`. Undefined when it
 * isn't one. This accepts everything the `semver` crate does; newer versions of dsc are stricter
 * and want an operator in front of every comparator.
 */
export function parseSemanticRequirement(text: string): SemanticRequirement | undefined {
    const trimmed = text.trim();
    if (/^[*xX]$/.test(trimmed)) {
        return [];
    }
    const comparators: Comparator[] = [];
    for (const part of trimmed.split(',')) {
        const match = COMPARATOR.exec(part.trim());
        if (!match) {
            return undefined;
        }
        const [, operator, major, minor, patch, prerelease] = match;
        const written = part.slice(part.indexOf(major));
        const wildcardMinor = /^\d+\.[*xX]/.test(written);
        const wildcardPatch = /^\d+\.[^.]+\.[*xX]/.test(written);
        // After a wildcard only another wildcard can follow, and a pre-release needs all three numbers.
        if ((wildcardMinor && patch !== undefined) || (prerelease !== undefined && patch === undefined) || !validPrerelease(prerelease ?? '')) {
            return undefined;
        }
        if (/\+/.test(written) && patch === undefined) {
            return undefined;
        }
        comparators.push({
            // Without an operator a version means "compatible with", and one with a wildcard means "exactly these parts".
            operator: (operator as Operator | undefined) ?? (wildcardMinor || wildcardPatch ? '=' : '^'),
            major: Number(major),
            minor: minor === undefined ? undefined : Number(minor),
            patch: patch === undefined ? undefined : Number(patch),
            prerelease: prerelease ?? '',
        });
    }
    return comparators;
}

function compareIdentifiers(left: string, right: string): number {
    const leftNumeric = /^\d+$/.test(left);
    const rightNumeric = /^\d+$/.test(right);
    if (leftNumeric && rightNumeric) {
        // By length first, so that numbers too large for a double still compare right.
        return left.length - right.length || (left < right ? -1 : left > right ? 1 : 0);
    }
    if (leftNumeric !== rightNumeric) {
        return leftNumeric ? -1 : 1;
    }
    return left < right ? -1 : left > right ? 1 : 0;
}

/** A release comes after every pre-release of it; pre-releases compare identifier by identifier. */
function comparePrerelease(left: string, right: string): number {
    if (left === right) {
        return 0;
    }
    if (left === '' || right === '') {
        return left === '' ? 1 : -1;
    }
    const a = left.split('.');
    const b = right.split('.');
    for (let index = 0; index < Math.max(a.length, b.length); index++) {
        if (index >= a.length || index >= b.length) {
            return index >= a.length ? -1 : 1;
        }
        const order = compareIdentifiers(a[index], b[index]);
        if (order !== 0) {
            return order;
        }
    }
    return 0;
}

function matchesExact(comparator: Comparator, version: SemanticVersion): boolean {
    return version.major === comparator.major
        && (comparator.minor === undefined || version.minor === comparator.minor)
        && (comparator.patch === undefined || version.patch === comparator.patch)
        && version.prerelease === comparator.prerelease;
}

/** `direction` is 1 for "greater than" and -1 for "less than". */
function matchesOrdered(comparator: Comparator, version: SemanticVersion, direction: 1 | -1): boolean {
    if (version.major !== comparator.major) {
        return (version.major - comparator.major) * direction > 0;
    }
    if (comparator.minor === undefined) {
        return false;
    }
    if (version.minor !== comparator.minor) {
        return (version.minor - comparator.minor) * direction > 0;
    }
    if (comparator.patch === undefined) {
        return false;
    }
    if (version.patch !== comparator.patch) {
        return (version.patch - comparator.patch) * direction > 0;
    }
    return comparePrerelease(version.prerelease, comparator.prerelease) * direction > 0;
}

function matchesTilde(comparator: Comparator, version: SemanticVersion): boolean {
    if (version.major !== comparator.major || (comparator.minor !== undefined && version.minor !== comparator.minor)) {
        return false;
    }
    if (comparator.patch !== undefined && version.patch !== comparator.patch) {
        return version.patch > comparator.patch;
    }
    return comparePrerelease(version.prerelease, comparator.prerelease) >= 0;
}

function matchesCaret(comparator: Comparator, version: SemanticVersion): boolean {
    if (version.major !== comparator.major) {
        return false;
    }
    const { minor, patch } = comparator;
    if (minor === undefined) {
        return true;
    }
    if (patch === undefined) {
        return comparator.major > 0 ? version.minor >= minor : version.minor === minor;
    }
    // The leftmost number that isn't zero is the one that may not change.
    if (comparator.major > 0) {
        if (version.minor !== minor) {
            return version.minor > minor;
        }
        if (version.patch !== patch) {
            return version.patch > patch;
        }
    } else if (minor > 0) {
        if (version.minor !== minor) {
            return false;
        }
        if (version.patch !== patch) {
            return version.patch > patch;
        }
    } else if (version.minor !== minor || version.patch !== patch) {
        return false;
    }
    return comparePrerelease(version.prerelease, comparator.prerelease) >= 0;
}

function matchesComparator(comparator: Comparator, version: SemanticVersion): boolean {
    switch (comparator.operator) {
        case '=':
            return matchesExact(comparator, version);
        case '>':
            return matchesOrdered(comparator, version, 1);
        case '>=':
            return matchesExact(comparator, version) || matchesOrdered(comparator, version, 1);
        case '<':
            return matchesOrdered(comparator, version, -1);
        case '<=':
            return matchesExact(comparator, version) || matchesOrdered(comparator, version, -1);
        case '~':
            return matchesTilde(comparator, version);
        case '^':
            return matchesCaret(comparator, version);
    }
}

/** Whether `version` meets every comparator of `requirement`. */
export function satisfies(requirement: SemanticRequirement, version: SemanticVersion): boolean {
    if (!requirement.every(comparator => matchesComparator(comparator, version))) {
        return false;
    }
    // A pre-release is only let in by a comparator that names a pre-release of the very same version.
    return version.prerelease === '' || requirement.some(comparator =>
        comparator.prerelease !== ''
        && comparator.major === version.major
        && comparator.minor === version.minor
        && comparator.patch === version.patch);
}

/**
 * True when `version` is a pre-release that is turned down for being one: the release it leads up
 * to would meet the requirement. `>=3.0.0` doesn't let `3.4.0-preview.6` in, which surprises.
 */
export function refusedAsPrerelease(requirement: SemanticRequirement, version: SemanticVersion): boolean {
    return version.prerelease !== '' && !satisfies(requirement, version) && satisfies(requirement, { ...version, prerelease: '' });
}

/**
 * Whether a resource of `version` meets `requirement`, the way dsc decides it for `requireVersion`.
 * A resource has a semantic version or, deprecated, a date for a version; a date is only met by
 * that very date. Undefined when the requirement or the version can't be read.
 */
export function resourceVersionSatisfies(requirement: string, version: string): boolean | undefined {
    const wanted = requirement.trim();
    const actual = version.trim();
    if (!wanted || !actual) {
        return undefined;
    }
    const semantic = parseSemanticVersion(actual);
    if (!semantic && !DATE_LIKE.test(actual)) {
        return undefined;
    }
    if (DATE_LIKE.test(wanted)) {
        return wanted === actual;
    }
    const parsed = parseSemanticRequirement(wanted);
    if (!parsed) {
        return undefined;
    }
    return !!semantic && satisfies(parsed, semantic);
}

/** Orders versions from old to new. What isn't a semantic version comes first, in the order of its text. */
export function compareVersions(left: string, right: string): number {
    const a = parseSemanticVersion(left);
    const b = parseSemanticVersion(right);
    if (!a || !b) {
        return a ? 1 : b ? -1 : left < right ? -1 : left > right ? 1 : 0;
    }
    return a.major - b.major || a.minor - b.minor || a.patch - b.patch || comparePrerelease(a.prerelease, b.prerelease);
}
