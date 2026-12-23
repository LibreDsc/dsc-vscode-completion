// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import * as fs from 'fs';
import * as path from 'path';
import { Log } from '../types';
import { DirectoryWatch, directoryIdentity } from './directoryWatch';

const CHECK_DEBOUNCE_MS = 250;
/** More directories than this are not watched; a document that includes from that many places is rare. */
const MAX_DIRECTORIES = 32;

function isFile(filePath: string): boolean {
    try {
        return fs.statSync(filePath).isFile();
    } catch {
        return false;
    }
}

/** The directory itself, or else the closest directory above it that exists. */
function nearestDirectory(directory: string): string | undefined {
    let current = directory;
    for (;;) {
        if (directoryIdentity(current) !== undefined) {
            return current;
        }
        const parent = path.dirname(current);
        if (parent === current) {
            return undefined;
        }
        current = parent;
    }
}

/**
 * Notices when a file that an open document includes appears or disappears, so that the problem
 * about a missing file comes and goes without the document being edited. A client only watches
 * the files of its workspace, and a document doesn't have to be in one; the server therefore
 * watches the directories of the included files itself.
 */
export class IncludeWatcher {
    /** Per document: the files it includes, and whether each was there when it was last looked at. */
    private readonly targets = new Map<string, Map<string, boolean>>();
    private readonly watches = new Map<string, DirectoryWatch>();
    private timer: ReturnType<typeof setTimeout> | undefined;
    private disposed = false;

    /** @param onChange Called with the address of a document when one of its included files appeared or disappeared. */
    constructor(
        private readonly log: Log,
        private readonly onChange: (uri: string) => void,
        private readonly debounceMs = CHECK_DEBOUNCE_MS,
    ) {}

    /** Tells which files a document includes, and whether each of them existed when the document was checked. */
    set(uri: string, files: Map<string, boolean>): void {
        if (this.disposed) {
            return;
        }
        if (files.size > 0) {
            this.targets.set(uri, new Map(files));
        } else {
            this.targets.delete(uri);
        }
        this.updateWatches(true);
    }

    /** Forgets a document. */
    delete(uri: string): void {
        this.set(uri, new Map());
    }

    /** @param recheck Whether to look at the files again when a watch was started. */
    private updateWatches(recheck: boolean): void {
        const wanted = new Set<string>();
        for (const files of this.targets.values()) {
            for (const file of files.keys()) {
                // When the directory of the file isn't there yet, its creation shows up in the one above.
                const directory = nearestDirectory(path.dirname(file));
                if (directory && wanted.size < MAX_DIRECTORIES) {
                    wanted.add(directory);
                }
            }
        }

        for (const [directory, watch] of this.watches) {
            if (!wanted.has(directory) || !watch.isCurrent()) {
                watch.close();
                this.watches.delete(directory);
            }
        }
        let added = false;
        for (const directory of wanted) {
            if (this.watches.has(directory)) {
                continue;
            }
            try {
                this.watches.set(directory, new DirectoryWatch(
                    directory,
                    () => this.schedule(),
                    error => this.log.debug(`Stopped watching ${directory}: ${error instanceof Error ? error.message : String(error)}`),
                ));
                added = true;
            } catch (error) {
                this.log.debug(`Could not watch ${directory}: ${error instanceof Error ? error.message : String(error)}`);
            }
        }
        if (added && recheck) {
            // A file may have appeared between the check of the document and the start of the watch.
            this.schedule();
        }
    }

    private schedule(): void {
        if (this.timer || this.disposed) {
            return;
        }
        this.timer = setTimeout(() => {
            this.timer = undefined;
            this.check();
        }, this.debounceMs);
    }

    /**
     * Looks at every included file again. The operating system also reports files that were only
     * read, so an event by itself says little; what counts is whether a file is there now.
     */
    private check(): void {
        const changed: string[] = [];
        for (const [uri, files] of this.targets) {
            let differs = false;
            for (const [file, existed] of files) {
                const exists = isFile(file);
                if (exists !== existed) {
                    files.set(file, exists);
                    differs = true;
                }
            }
            if (differs) {
                changed.push(uri);
            }
        }
        // A directory that was missing may be there now, and is then the one to watch.
        this.updateWatches(false);
        changed.forEach(uri => this.onChange(uri));
    }

    dispose(): void {
        this.disposed = true;
        if (this.timer) {
            clearTimeout(this.timer);
            this.timer = undefined;
        }
        for (const watch of this.watches.values()) {
            watch.close();
        }
        this.watches.clear();
        this.targets.clear();
    }
}
