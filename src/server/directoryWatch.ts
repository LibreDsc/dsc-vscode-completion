// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import * as fs from 'fs';

/**
 * What tells a directory from another one that later takes its place at the same path. Undefined
 * when there is no directory at the path.
 */
export function directoryIdentity(directory: string): string | undefined {
    try {
        const stats = fs.statSync(directory, { bigint: true });
        return stats.isDirectory() ? `${stats.dev}:${stats.ino}` : undefined;
    } catch {
        return undefined;
    }
}

/**
 * A watch on one directory. The operating system watches the directory itself, not its path: when
 * the directory is removed, or replaced by another one with the same name, the watch goes quiet.
 * {@link isCurrent} tells whether that happened, so that whoever holds the watch can start a new one.
 */
export class DirectoryWatch {
    private watcher: fs.FSWatcher | undefined;
    private readonly identity: string | undefined;

    /**
     * Throws when the directory can't be watched.
     * @param onEvent Called with the name of the file something happened to, when the platform says which.
     * @param onError Called when the watch stopped working.
     */
    constructor(
        readonly directory: string,
        onEvent: (fileName: string | undefined) => void,
        onError: (error: unknown) => void,
    ) {
        this.identity = directoryIdentity(directory);
        const watcher = fs.watch(directory, { persistent: false }, (_event, fileName) => {
            onEvent(fileName === null ? undefined : fileName.toString());
        });
        watcher.on('error', error => {
            this.close();
            onError(error);
        });
        this.watcher = watcher;
    }

    /** False once the watch failed, or the directory was removed or replaced since the watch started. */
    isCurrent(): boolean {
        return this.watcher !== undefined && this.identity !== undefined && directoryIdentity(this.directory) === this.identity;
    }

    close(): void {
        const watcher = this.watcher;
        this.watcher = undefined;
        try {
            watcher?.close();
        } catch {
            // Already closed.
        }
    }
}
