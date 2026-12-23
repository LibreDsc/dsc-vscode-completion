// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, it } from 'mocha';
import { IncludeWatcher } from '../src/server/includeWatcher';
import { Log } from '../src/types';

const quiet: Log = { trace: () => undefined, debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined };
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

describe('Include watcher', function () {
    this.timeout(20000);

    const DOCUMENT = 'file:///somewhere/main.dsc.yaml';
    let directory: string;
    let watcher: IncludeWatcher;
    let changes: string[];

    /** Waits until `count` changes were reported, or until it is clear that they won't be. */
    async function changeCount(count: number, patience = 4000): Promise<number> {
        const end = Date.now() + patience;
        while (changes.length < count && Date.now() < end) {
            await sleep(50);
        }
        return changes.length;
    }

    beforeEach(() => {
        directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dsc-include-test-'));
        changes = [];
        watcher = new IncludeWatcher(quiet, uri => changes.push(uri), 50);
    });

    afterEach(() => {
        watcher.dispose();
        fs.rmSync(directory, { recursive: true, force: true });
    });

    it('tells when an included file appears and when it disappears', async () => {
        const included = path.join(directory, 'included.dsc.yaml');
        watcher.set(DOCUMENT, new Map([[included, false]]));
        await sleep(200);
        assert.deepStrictEqual(changes, []);

        fs.writeFileSync(included, 'resources: []\n');
        assert.strictEqual(await changeCount(1), 1);
        assert.deepStrictEqual(changes, [DOCUMENT]);

        await sleep(200);
        fs.rmSync(included);
        assert.strictEqual(await changeCount(2), 2);
    });

    it('says nothing when an included file is only read or written, or when another file appears', async () => {
        const included = path.join(directory, 'included.dsc.yaml');
        fs.writeFileSync(included, 'resources: []\n');
        watcher.set(DOCUMENT, new Map([[included, true]]));

        fs.readFileSync(included);
        fs.writeFileSync(included, 'resources: []\n# changed\n');
        fs.writeFileSync(path.join(directory, 'other.dsc.yaml'), 'resources: []\n');
        assert.strictEqual(await changeCount(1, 1000), 0);
    });

    it('notices a file in a directory that did not exist yet', async () => {
        const included = path.join(directory, 'shared', 'parts', 'included.dsc.yaml');
        watcher.set(DOCUMENT, new Map([[included, false]]));
        await sleep(200);

        fs.mkdirSync(path.dirname(included), { recursive: true });
        await sleep(300);
        fs.writeFileSync(included, 'resources: []\n');
        assert.strictEqual(await changeCount(1), 1);
    });

    it('notices a file that appeared between the check of the document and the start of the watch', async () => {
        const included = path.join(directory, 'included.dsc.yaml');
        fs.writeFileSync(included, 'resources: []\n');
        // The document was checked when the file wasn't there yet.
        watcher.set(DOCUMENT, new Map([[included, false]]));
        assert.strictEqual(await changeCount(1), 1);
    });

    it('forgets a document', async () => {
        const included = path.join(directory, 'included.dsc.yaml');
        watcher.set(DOCUMENT, new Map([[included, false]]));
        watcher.delete(DOCUMENT);
        fs.writeFileSync(included, 'resources: []\n');
        assert.strictEqual(await changeCount(1, 1000), 0);
    });
});
