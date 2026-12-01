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
    accessSync(filePath: string, mode?: number): void;
}

export interface DscLocation {
    dscPath: string;
    dscRoot?: string;
}

/**
 * Returns true if the directory is the WindowsApps App Execution Alias folder.
 */
export function isWindowsAppsAliasDir(dirPath: string): boolean {
    const trimmed = dirPath.trim().replace(/[\\/]+$/, '');
    return /(?:^|[\\/])microsoft[\\/]windowsapps$/i.test(trimmed);
}

/**
 * Checks whether an executable candidate exists and can be executed.
 * On Windows, MSIX App Execution Aliases are IO_REPARSE_TAG_APPEXECLINK reparse
 * points: fs.statSync() fails with EACCES/ENOTSUP/EINVAL, whereas lstatSync()
 * reports a symbolic link and accessSync() succeeds.
 */
export function isExecutableAvailable(
    filePath: string,
    platform: NodeJS.Platform = process.platform,
    fsImpl: FileSystemLike = fs
): boolean {
    try {
        const stat = fsImpl.statSync(filePath);
        if (!stat.isFile()) {
            return false;
        }
        if (platform !== 'win32') {
            fsImpl.accessSync(filePath, fs.constants.X_OK);
        }
        return true;
    } catch (err) {
        if (platform === 'win32') {
            const code = (err as NodeJS.ErrnoException).code;
            if (code === 'EACCES' || code === 'ENOTSUP' || code === 'EINVAL') {
                try {
                    const lstat = fsImpl.lstatSync(filePath);
                    if (lstat.isSymbolicLink() && !lstat.isDirectory()) {
                        fsImpl.accessSync(filePath, fs.constants.X_OK);
                        return true;
                    }
                } catch {
                    return false;
                }
            }
        }
        return false;
    }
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
        let dir = rawDir.trim();
        if (platform === 'win32' && dir.startsWith('"') && dir.endsWith('"') && dir.length >= 2) {
            dir = dir.slice(1, -1).trim();
        }
        if (!dir) {
            continue;
        }

        const candidate = pathApi.join(dir, dscExecutable);
        if (isExecutableAvailable(candidate, platform, fsImpl)) {
            const isAliasDir = platform === 'win32' && isWindowsAppsAliasDir(dir);
            return {
                dscPath: candidate,
                dscRoot: isAliasDir ? undefined : dir,
            };
        }
    }

    return undefined;
}
