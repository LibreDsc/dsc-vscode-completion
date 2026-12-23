// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import * as assert from 'assert';
import { describe, it } from 'mocha';
import {
    compareVersions, parseSemanticRequirement, parseSemanticVersion, refusedAsPrerelease, resourceVersionSatisfies, satisfies,
} from '../src/language/versions';

function meets(requirement: string, version: string): boolean {
    const wanted = parseSemanticRequirement(requirement);
    const actual = parseSemanticVersion(version);
    assert.ok(wanted, `'${requirement}' should be a requirement`);
    assert.ok(actual, `'${version}' should be a version`);
    return satisfies(wanted, actual);
}

/** Checks which of `versions` meet `requirement`; the ones in `met` do, the others don't. */
function expectMet(requirement: string, met: string[], unmet: string[]): void {
    for (const version of met) {
        assert.strictEqual(meets(requirement, version), true, `${version} should meet ${requirement}`);
    }
    for (const version of unmet) {
        assert.strictEqual(meets(requirement, version), false, `${version} should not meet ${requirement}`);
    }
}

describe('Versions', () => {
    describe('parsing', () => {
        it('reads a version with its pre-release', () => {
            assert.deepStrictEqual(parseSemanticVersion('3.4.0-preview.6'), { major: 3, minor: 4, patch: 0, prerelease: 'preview.6' });
            assert.deepStrictEqual(parseSemanticVersion('1.2.3+build.5'), { major: 1, minor: 2, patch: 3, prerelease: '' });
        });

        it('turns down what is not a version', () => {
            for (const text of ['', '1.2', '1.2.3.4', '01.2.3', 'v1.2.3', '1.2.3-', '1.2.3-01', '2026-02-03']) {
                assert.strictEqual(parseSemanticVersion(text), undefined, text);
            }
        });

        it('turns down what is not a requirement', () => {
            for (const text of ['', 'latest', '>=', '1.2.3.4', '1.*.3', '01.2.3', '>=1.2-preview', '>=1.0.0,', '>=1.0.0 <2.0.0', '*, >=1.0.0']) {
                assert.strictEqual(parseSemanticRequirement(text), undefined, text);
            }
        });
    });

    describe('requirements', () => {
        it('compares with >=, >, <= and <', () => {
            expectMet('>=1.2.0', ['1.2.0', '1.2.1', '1.3.0', '2.0.0'], ['1.1.9', '0.9.0']);
            expectMet('>1.2.0', ['1.2.1', '2.0.0'], ['1.2.0', '1.1.0']);
            expectMet('<=1.2.0', ['1.2.0', '1.1.9', '0.1.0'], ['1.2.1', '2.0.0']);
            expectMet('<1.2.0', ['1.1.9'], ['1.2.0', '1.3.0']);
        });

        it('reads a version that leaves numbers out as every version that starts that way', () => {
            expectMet('>1.2', ['1.3.0', '2.0.0'], ['1.2.9', '1.1.0']);
            expectMet('<=1.2', ['1.2.9', '1.1.0'], ['1.3.0']);
            expectMet('=1.2', ['1.2.0', '1.2.9'], ['1.3.0', '2.2.0']);
            expectMet('=1', ['1.0.0', '1.9.9'], ['2.0.0', '0.9.0']);
        });

        it('keeps = to exactly that version', () => {
            expectMet('=1.0.0', ['1.0.0'], ['1.0.1', '1.1.0', '0.9.9']);
        });

        it('lets ^ change everything behind the first number that is not zero', () => {
            expectMet('^1.2', ['1.2.0', '1.9.9'], ['1.1.9', '2.0.0']);
            expectMet('^1.2.3', ['1.2.3', '1.2.4', '1.3.0'], ['1.2.2', '2.0.0']);
            expectMet('^0.2.3', ['0.2.3', '0.2.9'], ['0.2.2', '0.3.0', '1.0.0']);
            expectMet('^0.0.3', ['0.0.3'], ['0.0.4', '0.1.0']);
            expectMet('^0.0', ['0.0.0', '0.0.9'], ['0.1.0']);
            expectMet('^1', ['1.0.0', '1.9.0'], ['2.0.0']);
        });

        it('lets ~ change the last number that is written', () => {
            expectMet('~1.2.3', ['1.2.3', '1.2.9'], ['1.2.2', '1.3.0']);
            expectMet('~1.2', ['1.2.0', '1.2.9'], ['1.3.0', '1.1.9']);
            expectMet('~1', ['1.0.0', '1.9.9'], ['2.0.0']);
        });

        it('reads a version without an operator as ^, and one with a wildcard as those numbers', () => {
            expectMet('1.2.3', ['1.2.3', '1.9.0'], ['1.2.2', '2.0.0']);
            expectMet('1.*', ['1.0.0', '1.9.9'], ['2.0.0']);
            expectMet('1.2.*', ['1.2.0', '1.2.9'], ['1.3.0']);
            expectMet('1.x.X', ['1.4.2'], ['2.0.0']);
            expectMet('*', ['0.0.1', '99.0.0'], []);
        });

        it('wants every comparator between commas to be met', () => {
            expectMet('>=1.0.0, <2.0.0', ['1.0.0', '1.9.9'], ['0.9.9', '2.0.0']);
            expectMet('>= 1.2.0 ,<1.4', ['1.2.0', '1.3.9'], ['1.4.0']);
        });

        it('lets a pre-release in only where a pre-release of that version is named', () => {
            // The way dsc 3.4.0-preview.6 answers `directives.version: ">=3.0.0"`.
            expectMet('>=3.0.0', ['3.4.0'], ['3.4.0-preview.6']);
            expectMet('*', [], ['3.4.0-preview.6']);
            expectMet('>=3.4.0-preview.1', ['3.4.0-preview.6', '3.4.0-preview.10', '3.4.0', '3.5.0'], ['3.5.0-preview.1', '3.4.0-alpha']);
            expectMet('>=3.4.0-preview.10', ['3.4.0-preview.11'], ['3.4.0-preview.6']);
            expectMet('=3.4.0-preview.6', ['3.4.0-preview.6'], ['3.4.0', '3.4.0-preview.7']);
            expectMet('^3.4.0-preview.1', ['3.4.0-preview.6', '3.9.0'], ['3.9.0-rc.1']);
            expectMet('>=3.3.0-rc.1, <3.5.0', ['3.3.0-rc.2', '3.4.0'], ['3.4.0-preview.6']);
        });

        it('tells when a pre-release is turned down for being one', () => {
            const refused = (requirement: string, version: string): boolean => {
                const wanted = parseSemanticRequirement(requirement);
                const actual = parseSemanticVersion(version);
                return !!wanted && !!actual && refusedAsPrerelease(wanted, actual);
            };
            assert.strictEqual(refused('>=3.0.0', '3.4.0-preview.6'), true);
            assert.strictEqual(refused('>=99.0.0', '3.4.0-preview.6'), false);
            assert.strictEqual(refused('>=3.4.0-preview.1', '3.4.0-preview.6'), false);
            assert.strictEqual(refused('>=3.0.0', '2.0.0'), false);
        });
    });

    describe('resource versions', () => {
        it('checks a semantic version against the requirement', () => {
            assert.strictEqual(resourceVersionSatisfies('>=1.2.0', '1.3.0'), true);
            assert.strictEqual(resourceVersionSatisfies('>=99.0.0', '1.3.0'), false);
            assert.strictEqual(resourceVersionSatisfies(' =1.0.0 ', '1.0.0'), true);
        });

        it('meets a date only with that very date', () => {
            assert.strictEqual(resourceVersionSatisfies('2026-02-03', '2026-02-03'), true);
            assert.strictEqual(resourceVersionSatisfies('2026-02-03', '2026-02-04'), false);
            assert.strictEqual(resourceVersionSatisfies('2026-02-03', '2026-02-03-preview'), false);
            assert.strictEqual(resourceVersionSatisfies('2026-02-03', '1.0.0'), false);
            assert.strictEqual(resourceVersionSatisfies('>=1.0.0', '2026-02-03'), false);
        });

        it('says nothing about what it cannot read', () => {
            assert.strictEqual(resourceVersionSatisfies('newest', '1.0.0'), undefined);
            assert.strictEqual(resourceVersionSatisfies('>=1.0.0', 'unknown'), undefined);
            assert.strictEqual(resourceVersionSatisfies('', '1.0.0'), undefined);
        });
    });

    it('orders versions from old to new', () => {
        const versions = ['1.10.0', '1.2.0', '2.0.0-rc.1', '2.0.0', '1.2.0-preview.2', '1.2.0-preview.10', '2026-02-03'];
        assert.deepStrictEqual(
            [...versions].sort(compareVersions),
            ['2026-02-03', '1.2.0-preview.2', '1.2.0-preview.10', '1.2.0', '1.10.0', '2.0.0-rc.1', '2.0.0'],
        );
    });
});
