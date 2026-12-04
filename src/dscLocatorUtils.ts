import * as fs from 'fs';
import * as path from 'path';

export interface StatLike {
    isFile(): boolean;
    isSymbolicLink(): boolean;
    isDirectory(): boolean;
}

export interface FileSystemLike {
    statSync(filePath: string): StatLike;
    lstatSync(filePath: string): StatLike;
    readlinkSync(filePath: string): string;
    accessSync(filePath: string, mode?: number): void;
}

export type ExecutableKind = 'file' | 'alias';

export interface DscLocation {
    dscPath: string;
    dscRoot?: string;
}

/**
 * Classifies an executable candidate as a regular `'file'`, a Windows MSIX
 * App Execution `'alias'`, or `undefined` if it cannot be executed.
 *
 * On Windows, MSIX App Execution Aliases are IO_REPARSE_TAG_APPEXECLINK
 * reparse points: fs.statSync() fails on the alias path with
 * EACCES/ENOTSUP/EINVAL, whereas lstatSync() reports a symlink whose
 * readlinkSync() target resolves to an existing regular file and accessSync()
 * succeeds. Checking the resolved target prevents dead links from being
 * mistaken for execution aliases.
 */
export function resolveExecutableKind(
    filePath: string,
    platform: NodeJS.Platform = process.platform,
    fsImpl: FileSystemLike = fs
): ExecutableKind | undefined {
    try {
        const stat = fsImpl.statSync(filePath);
        if (!stat.isFile()) {
            return undefined;
        }
        if (platform !== 'win32') {
            fsImpl.accessSync(filePath, fs.constants.X_OK);
        }
        return 'file';
    } catch (err) {
        if (platform === 'win32') {
            const code = (err as NodeJS.ErrnoException).code;
            if (code === 'EACCES' || code === 'ENOTSUP' || code === 'EINVAL') {
                try {
                    const lstat = fsImpl.lstatSync(filePath);
                    if (!lstat.isSymbolicLink() || lstat.isDirectory()) {
                        return undefined;
                    }
                    const rawTarget = fsImpl.readlinkSync(filePath);
                    if (!rawTarget) {
                        return undefined;
                    }
                    const resolvedTarget = path.win32.resolve(path.win32.dirname(filePath), rawTarget);
                    if (!fsImpl.statSync(resolvedTarget).isFile()) {
                        return undefined;
                    }
                    fsImpl.accessSync(filePath, fs.constants.X_OK);
                    return 'alias';
                } catch {
                    return undefined;
                }
            }
        }
        return undefined;
    }
}

/**
 * Checks whether an executable candidate exists and can be executed.
 */
export function isExecutableAvailable(
    filePath: string,
    platform: NodeJS.Platform = process.platform,
    fsImpl: FileSystemLike = fs
): boolean {
    return resolveExecutableKind(filePath, platform, fsImpl) !== undefined;
}

/**
 * Searches PATH for the dsc executable, supporting MSIX App Execution Aliases.
 */
export function findDscInPath(
    pathEnv: string,
    platform: NodeJS.Platform = process.platform,
    fsImpl: FileSystemLike = fs
): DscLocation | undefined {
    const dscExecutable = platform === 'win32' ? 'dsc.exe' : 'dsc';
    const pathSeparator = platform === 'win32' ? ';' : ':';
    const pathApi = platform === 'win32' ? path.win32 : path.posix;
    const dirs = pathEnv.split(pathSeparator);

    for (const rawDir of dirs) {
        let dir = rawDir;
        if (platform === 'win32') {
            dir = dir.trim();
            if (dir.startsWith('"') && dir.endsWith('"') && dir.length >= 2) {
                dir = dir.slice(1, -1).trim();
            }
        }
        if (!dir) {
            continue;
        }

        const candidate = pathApi.join(dir, dscExecutable);
        const kind = resolveExecutableKind(candidate, platform, fsImpl);
        if (kind) {
            return {
                dscPath: candidate,
                dscRoot: kind === 'alias' ? undefined : dir,
            };
        }
    }

    return undefined;
}
