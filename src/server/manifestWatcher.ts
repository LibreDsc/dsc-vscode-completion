// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import * as fs from 'fs';
import * as path from 'path';
import { ResourceRegistry } from '../discovery/resourceRegistry';
import { Log } from '../types';
import { DirectoryWatch, directoryIdentity } from './directoryWatch';

const MANIFEST_PATTERN = /\.dsc\.(resource|adaptedResource|manifests)\.(json|ya?ml)$/i;
const WATCH_DEBOUNCE_MS = 2000;

/** What tells one version of a manifest from the next: when it was written (to the millisecond) and how big it is. */
type Signature = string;

function signatureOf(filePath: string): Signature | undefined {
    try {
        const stats = fs.statSync(filePath);
        return stats.isFile() ? `${Math.round(stats.mtimeMs)}:${stats.size}` : undefined;
    } catch {
        return undefined;
    }
}

/** The manifests in a directory, by file name. */
export function manifestSignatures(directory: string): Map<string, Signature> {
    const signatures = new Map<string, Signature>();
    let names: string[];
    try {
        names = fs.readdirSync(directory);
    } catch {
        return signatures;
    }
    for (const name of names) {
        if (MANIFEST_PATTERN.test(name)) {
            const signature = signatureOf(path.join(directory, name));
            if (signature) {
                signatures.set(name, signature);
            }
        }
    }
    return signatures;
}

function sameSignatures(a: Map<string, Signature>, b: Map<string, Signature>): boolean {
    return a.size === b.size && [...a].every(([name, signature]) => b.get(name) === signature);
}

interface Watched {
    watch: DirectoryWatch;
    /** The manifests as they were when they were last looked at. */
    known: Map<string, Signature>;
}

/**
 * Watches the directories dsc loads resource manifests from and refreshes the registry when a
 * manifest is added, changed or removed. The directories are outside the workspace, so the file
 * watching a client offers doesn't cover them; the server watches them itself.
 *
 * The operating system also reports a file that was only read (its time of last access changed),
 * and dsc reads every manifest when it lists resources. An event therefore only counts when the
 * manifest it is about was written, added or removed since it was last looked at.
 */
export class ManifestWatcher {
    private readonly watched = new Map<string, Watched>();
    private timer: ReturnType<typeof setTimeout> | undefined;

    constructor(
        private readonly log: Log,
        private readonly registry: ResourceRegistry,
        private readonly debounceMs = WATCH_DEBOUNCE_MS,
    ) {}

    /**
     * Brings the watches in line with the directories the registry knows now. A directory that
     * was removed or replaced since it was first watched, or whose watch failed, is watched anew:
     * the old watch no longer reports what happens in it.
     */
    update(): void {
        const directories = new Set(this.registry.getWatchDirectories());
        let changed = false;

        for (const [directory, entry] of this.watched) {
            if (!directories.has(directory)) {
                entry.watch.close();
                this.watched.delete(directory);
                changed = true;
            } else if (!entry.watch.isCurrent()) {
                this.rewatch(directory, entry);
                changed = true;
            }
        }
        for (const directory of directories) {
            if (!this.watched.has(directory) && this.watch(directory)) {
                changed = true;
            }
        }
        if (changed) {
            this.log.debug(`Watching ${this.watched.size} director${this.watched.size === 1 ? 'y' : 'ies'} for resource manifest changes`);
        }
    }

    /** Starts watching a directory. Returns the watch, or undefined when the directory isn't there or can't be watched. */
    private watch(directory: string): Watched | undefined {
        // A directory that isn't there (yet) is tried again on the next update.
        if (directoryIdentity(directory) === undefined) {
            return undefined;
        }
        try {
            const entry: Watched = {
                known: manifestSignatures(directory),
                watch: new DirectoryWatch(
                    directory,
                    fileName => this.changed(directory, entry, fileName),
                    error => this.log.debug(`Stopped watching ${directory}: ${error instanceof Error ? error.message : String(error)}`),
                ),
            };
            this.watched.set(directory, entry);
            return entry;
        } catch (error) {
            this.log.debug(`Could not watch ${directory}: ${error instanceof Error ? error.message : String(error)}`);
            return undefined;
        }
    }

    /**
     * Replaces a watch that no longer reports anything. What happened in the directory in the
     * meantime went unnoticed, so the registry is refreshed when its manifests are not the same.
     */
    private rewatch(directory: string, stale: Watched): void {
        stale.watch.close();
        this.watched.delete(directory);
        const current = this.watch(directory)?.known ?? new Map<string, Signature>();
        if (!sameSignatures(current, stale.known)) {
            this.schedule(directory);
        }
    }

    private changed(directory: string, entry: Watched, fileName: string | undefined): void {
        if (this.watched.get(directory) !== entry) {
            return;
        }
        if (!entry.watch.isCurrent()) {
            // The directory itself was removed or replaced.
            this.rewatch(directory, entry);
            return;
        }
        if (fileName === undefined) {
            // Some platforms don't say which file it was; look at all manifests.
            const current = manifestSignatures(directory);
            if (sameSignatures(current, entry.known)) {
                return;
            }
            entry.known = current;
        } else {
            const name = path.basename(fileName);
            if (!MANIFEST_PATTERN.test(name)) {
                return;
            }
            const signature = signatureOf(path.join(directory, name));
            if (signature === entry.known.get(name)) {
                return;
            }
            if (signature) {
                entry.known.set(name, signature);
            } else {
                entry.known.delete(name);
            }
        }
        this.schedule(directory);
    }

    private schedule(directory: string): void {
        this.registry.invalidateDirectory(directory);
        if (this.timer) {
            clearTimeout(this.timer);
        }
        this.timer = setTimeout(() => {
            this.timer = undefined;
            this.log.info('Resource manifests changed; refreshing');
            void this.registry.refresh({ changed: true });
        }, this.debounceMs);
    }

    private closeWatchers(): void {
        for (const entry of this.watched.values()) {
            entry.watch.close();
        }
        this.watched.clear();
    }

    dispose(): void {
        if (this.timer) {
            clearTimeout(this.timer);
        }
        this.closeWatchers();
    }
}
