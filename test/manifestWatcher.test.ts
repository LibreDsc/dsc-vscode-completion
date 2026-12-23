// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, it } from 'mocha';
import { ResourceRegistry } from '../src/discovery/resourceRegistry';
import { ManifestWatcher, manifestSignatures } from '../src/server/manifestWatcher';
import { Log } from '../src/types';

const quiet: Log = { trace: () => undefined, debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined };
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

describe('Manifest watcher', function () {
    this.timeout(20000);

    let root: string;
    let directory: string;
    let directories: string[];
    let watcher: ManifestWatcher;
    let refreshes: number;
    let invalidated: string[];

    /** Waits until `count` refreshes were asked for, or until it is clear that they won't be. */
    async function refreshCount(count: number, patience = 4000): Promise<number> {
        const end = Date.now() + patience;
        while (refreshes < count && Date.now() < end) {
            await sleep(50);
        }
        return refreshes;
    }

    beforeEach(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsc-watch-test-'));
        directory = path.join(root, 'resources');
        fs.mkdirSync(directory);
        directories = [directory];
        fs.writeFileSync(path.join(directory, 'echo.dsc.resource.json'), '{"type":"Test/Echo"}');
        fs.writeFileSync(path.join(directory, 'notes.txt'), 'not a manifest');
        refreshes = 0;
        invalidated = [];
        const registry = {
            getWatchDirectories: () => [...directories],
            invalidateDirectory: (changed: string) => invalidated.push(changed),
            refresh: () => {
                refreshes++;
                return Promise.resolve();
            },
        } as unknown as ResourceRegistry;
        watcher = new ManifestWatcher(quiet, registry, 100);
        watcher.update();
    });

    afterEach(() => {
        watcher.dispose();
        fs.rmSync(root, { recursive: true, force: true });
    });

    it('lists the manifests of a directory and nothing else', () => {
        assert.deepStrictEqual([...manifestSignatures(directory).keys()], ['echo.dsc.resource.json']);
        assert.strictEqual(manifestSignatures(path.join(directory, 'missing')).size, 0);
    });

    it('refreshes when a manifest is added, changed or removed', async () => {
        fs.writeFileSync(path.join(directory, 'added.dsc.manifests.yaml'), 'resources: []');
        assert.strictEqual(await refreshCount(1), 1);
        assert.deepStrictEqual([...new Set(invalidated)], [directory]);

        await sleep(200);
        fs.writeFileSync(path.join(directory, 'echo.dsc.resource.json'), '{"type":"Test/Echo","version":"2.0.0"}');
        assert.strictEqual(await refreshCount(2), 2);

        await sleep(200);
        fs.rmSync(path.join(directory, 'added.dsc.manifests.yaml'));
        assert.strictEqual(await refreshCount(3), 3);
    });

    it('does not refresh when a manifest is only read, or when another file changes', async () => {
        const manifest = path.join(directory, 'echo.dsc.resource.json');
        // What listing resources does: read the manifest, which moves its time of last access.
        fs.readFileSync(manifest);
        const stats = fs.statSync(manifest);
        fs.utimesSync(manifest, new Date(Date.now() + 5000), stats.mtime);
        fs.writeFileSync(path.join(directory, 'notes.txt'), 'changed');
        fs.writeFileSync(path.join(directory, 'vscode-completion-cache.json'), '{}');
        assert.strictEqual(await refreshCount(1, 1200), 0);
        assert.deepStrictEqual(invalidated, []);
    });

    it('watches a directory anew when another one took its place', async () => {
        // What an update of dsc can do: the directory goes and a new one comes at the same path.
        fs.renameSync(directory, path.join(root, 'replaced'));
        fs.mkdirSync(directory);
        fs.writeFileSync(path.join(directory, 'echo.dsc.resource.json'), '{"type":"Test/Echo","version":"2.0.0"}');
        // The registry changed, for example because the user asked for a refresh.
        watcher.update();
        // The manifests are not what they were, which went unnoticed.
        assert.strictEqual(await refreshCount(1), 1);

        await sleep(300);
        fs.writeFileSync(path.join(directory, 'added.dsc.resource.json'), '{"type":"Test/Added"}');
        assert.strictEqual(await refreshCount(2), 2, 'expected the new directory to be watched');
    });

    it('starts watching a directory that was not there at first', async () => {
        const later = path.join(root, 'later');
        directories = [directory, later];
        watcher.update();
        fs.mkdirSync(later);
        watcher.update();

        fs.writeFileSync(path.join(later, 'late.dsc.resource.json'), '{"type":"Test/Late"}');
        assert.strictEqual(await refreshCount(1), 1);
        assert.deepStrictEqual([...new Set(invalidated)], [later]);
    });

    it('stops watching a directory the registry no longer names', async () => {
        directories = [];
        watcher.update();
        fs.writeFileSync(path.join(directory, 'added.dsc.resource.json'), '{"type":"Test/Added"}');
        assert.strictEqual(await refreshCount(1, 1200), 0);
    });
});
