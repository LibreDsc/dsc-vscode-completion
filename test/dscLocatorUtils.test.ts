import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, it } from 'mocha';
import {
    FileSystemLike,
    StatLike,
    findDscInPath,
    isExecutableAvailable,
    resolveExecutableKind,
} from '../src/dscLocatorUtils';

function makeStat(kind: 'file' | 'symlink' | 'directory'): StatLike {
    return {
        isFile: () => kind === 'file',
        isSymbolicLink: () => kind === 'symlink',
        isDirectory: () => kind === 'directory',
    };
}

function makeError(code: string): NodeJS.ErrnoException {
    const err = new Error(`mock error: ${code}`) as NodeJS.ErrnoException;
    err.code = code;
    return err;
}

describe('DSC Locator Utilities', () => {
    describe('resolveExecutableKind / isExecutableAvailable', () => {
        it('returns file for a regular file on win32', () => {
            const fsMock: FileSystemLike = {
                statSync: () => makeStat('file'),
                lstatSync: () => makeStat('file'),
                readlinkSync: () => '',
                accessSync: () => undefined,
            };
            assert.strictEqual(resolveExecutableKind('C:\\dsc\\dsc.exe', 'win32', fsMock), 'file');
            assert.strictEqual(isExecutableAvailable('C:\\dsc\\dsc.exe', 'win32', fsMock), true);
        });

        it('returns undefined for a directory named dsc.exe', () => {
            const fsMock: FileSystemLike = {
                statSync: () => makeStat('directory'),
                lstatSync: () => makeStat('directory'),
                readlinkSync: () => '',
                accessSync: () => undefined,
            };
            assert.strictEqual(resolveExecutableKind('C:\\dsc\\dsc.exe', 'win32', fsMock), undefined);
            assert.strictEqual(isExecutableAvailable('C:\\dsc\\dsc.exe', 'win32', fsMock), false);
        });

        it('returns undefined on linux when statSync fails', () => {
            const fsMock: FileSystemLike = {
                statSync: () => {
                    throw makeError('ENOENT');
                },
                lstatSync: () => makeStat('symlink'),
                readlinkSync: () => '/usr/bin/dsc',
                accessSync: () => undefined,
            };
            assert.strictEqual(resolveExecutableKind('/usr/local/bin/dsc', 'linux', fsMock), undefined);
        });

        it('returns alias on win32 for MSIX App Execution Alias whose readlink target is a file', () => {
            const aliasPath = 'C:\\Users\\alice\\AppData\\Local\\Microsoft\\WindowsApps\\dsc.exe';
            const targetPath = 'C:\\Program Files\\WindowsApps\\Microsoft.DesiredStateConfiguration_3.2.3.0_x64__8wekyb3d8bbwe\\dsc.exe';
            const fsMock: FileSystemLike = {
                statSync: (p) => {
                    if (p === targetPath) {
                        return makeStat('file');
                    }
                    throw makeError('EACCES');
                },
                lstatSync: () => makeStat('symlink'),
                readlinkSync: (p) => {
                    if (p === aliasPath) {
                        return targetPath;
                    }
                    throw makeError('EINVAL');
                },
                accessSync: () => undefined,
            };
            assert.strictEqual(resolveExecutableKind(aliasPath, 'win32', fsMock), 'alias');
            assert.strictEqual(isExecutableAvailable(aliasPath, 'win32', fsMock), true);
        });

        it('returns alias on win32 when statSync throws ENOTSUP or EINVAL and target is a file', () => {
            const aliasPath = 'C:\\Users\\alice\\AppData\\Local\\Microsoft\\WindowsApps\\dsc.exe';
            const targetPath = 'C:\\Program Files\\WindowsApps\\Microsoft.DesiredStateConfiguration_3.2.3.0_x64__8wekyb3d8bbwe\\dsc.exe';
            for (const code of ['ENOTSUP', 'EINVAL']) {
                const fsMock: FileSystemLike = {
                    statSync: (p) => {
                        if (p === targetPath) {
                            return makeStat('file');
                        }
                        throw makeError(code);
                    },
                    lstatSync: () => makeStat('symlink'),
                    readlinkSync: () => targetPath,
                    accessSync: () => undefined,
                };
                assert.strictEqual(resolveExecutableKind(aliasPath, 'win32', fsMock), 'alias');
            }
        });

        it('returns undefined on win32 for a dead symlink whose readlink target does not exist', () => {
            const deadLink = 'C:\\dead\\dsc.exe';
            const missingTarget = 'C:\\dead\\missing.exe';
            const fsMock: FileSystemLike = {
                statSync: (p) => {
                    if (p === deadLink) {
                        throw makeError('EACCES');
                    }
                    throw makeError('ENOENT');
                },
                lstatSync: () => makeStat('symlink'),
                readlinkSync: () => missingTarget,
                accessSync: () => undefined,
            };
            assert.strictEqual(resolveExecutableKind(deadLink, 'win32', fsMock), undefined);
        });

        it('returns undefined on win32 when readlink target is a directory', () => {
            const linkPath = 'C:\\links\\dsc.exe';
            const targetDir = 'C:\\some\\dir';
            const fsMock: FileSystemLike = {
                statSync: (p) => {
                    if (p === targetDir) {
                        return makeStat('directory');
                    }
                    throw makeError('EACCES');
                },
                lstatSync: () => makeStat('symlink'),
                readlinkSync: () => targetDir,
                accessSync: () => undefined,
            };
            assert.strictEqual(resolveExecutableKind(linkPath, 'win32', fsMock), undefined);
        });

        it('returns undefined on win32 when readlinkSync fails', () => {
            const fsMock: FileSystemLike = {
                statSync: () => {
                    throw makeError('EACCES');
                },
                lstatSync: () => makeStat('symlink'),
                readlinkSync: () => {
                    throw makeError('EINVAL');
                },
                accessSync: () => undefined,
            };
            assert.strictEqual(resolveExecutableKind('C:\\broken\\dsc.exe', 'win32', fsMock), undefined);
        });

        it('returns undefined on win32 when statSync throws EACCES on a non-symlink file', () => {
            const fsMock: FileSystemLike = {
                statSync: () => {
                    throw makeError('EACCES');
                },
                lstatSync: () => makeStat('file'),
                readlinkSync: () => '',
                accessSync: () => undefined,
            };
            assert.strictEqual(resolveExecutableKind('C:\\locked\\dsc.exe', 'win32', fsMock), undefined);
        });

        it('returns undefined on win32 when accessSync fails on an alias', () => {
            const aliasPath = 'C:\\broken\\dsc.exe';
            const targetPath = 'C:\\target\\dsc.exe';
            const fsMock: FileSystemLike = {
                statSync: (p) => {
                    if (p === targetPath) {
                        return makeStat('file');
                    }
                    throw makeError('EACCES');
                },
                lstatSync: () => makeStat('symlink'),
                readlinkSync: () => targetPath,
                accessSync: () => {
                    throw makeError('ENOENT');
                },
            };
            assert.strictEqual(resolveExecutableKind(aliasPath, 'win32', fsMock), undefined);
        });

        it('rejects real directories and accepts real files', () => {
            const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsc-locator-test-'));
            try {
                const subDir = path.join(tmpDir, 'dsc.exe');
                fs.mkdirSync(subDir);
                assert.strictEqual(isExecutableAvailable(subDir), false);

                const filePath = path.join(tmpDir, 'real-dsc.exe');
                fs.writeFileSync(filePath, '');
                if (process.platform !== 'win32') {
                    fs.chmodSync(filePath, 0o755);
                }
                assert.strictEqual(isExecutableAvailable(filePath), true);
            } finally {
                fs.rmSync(tmpDir, { recursive: true, force: true });
            }
        });
    });

    describe('findDscInPath', () => {
        it('returns dscPath and dscRoot for standard PATH entry on win32', () => {
            const fsMock: FileSystemLike = {
                statSync: (p) => {
                    if (p === 'C:\\Program Files\\dsc\\dsc.exe') {
                        return makeStat('file');
                    }
                    throw makeError('ENOENT');
                },
                lstatSync: () => {
                    throw makeError('ENOENT');
                },
                readlinkSync: () => {
                    throw makeError('EINVAL');
                },
                accessSync: () => undefined,
            };

            const result = findDscInPath('C:\\Windows\\System32;C:\\Program Files\\dsc', 'win32', fsMock);
            assert.deepStrictEqual(result, {
                dscPath: 'C:\\Program Files\\dsc\\dsc.exe',
                dscRoot: 'C:\\Program Files\\dsc',
                kind: 'file',
            });
        });

        it('omits dscRoot whenever alias branch is taken regardless of directory name', () => {
            const aliasPath = 'C:\\CustomAliasDir\\dsc.exe';
            const targetPath = 'C:\\Program Files\\WindowsApps\\Microsoft.DesiredStateConfiguration_3.2.3.0_x64__8wekyb3d8bbwe\\dsc.exe';
            const fsMock: FileSystemLike = {
                statSync: (p) => {
                    if (p === targetPath) {
                        return makeStat('file');
                    }
                    if (p === aliasPath) {
                        throw makeError('EACCES');
                    }
                    throw makeError('ENOENT');
                },
                lstatSync: (p) => {
                    if (p === aliasPath) {
                        return makeStat('symlink');
                    }
                    throw makeError('ENOENT');
                },
                readlinkSync: (p) => {
                    if (p === aliasPath) {
                        return targetPath;
                    }
                    throw makeError('EINVAL');
                },
                accessSync: (p) => {
                    if (p !== aliasPath) {
                        throw makeError('ENOENT');
                    }
                },
            };

            const result = findDscInPath('; "C:\\CustomAliasDir" ;C:\\other;', 'win32', fsMock);
            assert.deepStrictEqual(result, {
                dscPath: aliasPath,
                dscRoot: undefined,
                kind: 'alias',
            });
        });

        it('keeps dscRoot when a regular file is placed in WindowsApps', () => {
            const regularInWindowsApps = 'C:\\Users\\alice\\AppData\\Local\\Microsoft\\WindowsApps\\dsc.exe';
            const fsMock: FileSystemLike = {
                statSync: (p) => {
                    if (p === regularInWindowsApps) {
                        return makeStat('file');
                    }
                    throw makeError('ENOENT');
                },
                lstatSync: () => makeStat('file'),
                readlinkSync: () => '',
                accessSync: () => undefined,
            };

            const result = findDscInPath(
                'C:\\Users\\alice\\AppData\\Local\\Microsoft\\WindowsApps',
                'win32',
                fsMock
            );
            assert.deepStrictEqual(result, {
                dscPath: regularInWindowsApps,
                dscRoot: 'C:\\Users\\alice\\AppData\\Local\\Microsoft\\WindowsApps',
                kind: 'file',
            });
        });

        it('skips a dead link earlier in PATH and finds a later working dsc.exe', () => {
            const deadLink = 'C:\\dead\\dsc.exe';
            const workingExe = 'C:\\working\\dsc.exe';
            const fsMock: FileSystemLike = {
                statSync: (p) => {
                    if (p === workingExe) {
                        return makeStat('file');
                    }
                    if (p === deadLink) {
                        throw makeError('EACCES');
                    }
                    throw makeError('ENOENT');
                },
                lstatSync: (p) => {
                    if (p === deadLink) {
                        return makeStat('symlink');
                    }
                    return makeStat('file');
                },
                readlinkSync: () => 'C:\\dead\\nonexistent.exe',
                accessSync: () => undefined,
            };

            const result = findDscInPath('C:\\dead;C:\\working', 'win32', fsMock);
            assert.deepStrictEqual(result, {
                dscPath: workingExe,
                dscRoot: 'C:\\working',
                kind: 'file',
            });
        });

        it('respects PATH precedence and stops at first match', () => {
            const firstPath = 'C:\\first\\dsc.exe';
            const secondPath = 'C:\\Users\\alice\\AppData\\Local\\Microsoft\\WindowsApps\\dsc.exe';
            const targetPath = 'C:\\Program Files\\WindowsApps\\Microsoft.DesiredStateConfiguration_3.2.3.0_x64__8wekyb3d8bbwe\\dsc.exe';
            const fsMock: FileSystemLike = {
                statSync: (p) => {
                    if (p === firstPath || p === targetPath) {
                        return makeStat('file');
                    }
                    if (p === secondPath) {
                        throw makeError('EACCES');
                    }
                    throw makeError('ENOENT');
                },
                lstatSync: (p) => {
                    if (p === secondPath) {
                        return makeStat('symlink');
                    }
                    return makeStat('file');
                },
                readlinkSync: () => targetPath,
                accessSync: () => undefined,
            };

            const result = findDscInPath(
                'C:\\first;C:\\Users\\alice\\AppData\\Local\\Microsoft\\WindowsApps',
                'win32',
                fsMock
            );
            assert.deepStrictEqual(result, {
                dscPath: firstPath,
                dscRoot: 'C:\\first',
                kind: 'file',
            });
        });

        it('finds dsc on POSIX PATH without trimming directory spaces', () => {
            const spacedDir = '/opt/my dsc ';
            const expectedPath = '/opt/my dsc /dsc';
            const fsMock: FileSystemLike = {
                statSync: (p) => {
                    if (p === expectedPath) {
                        return makeStat('file');
                    }
                    throw makeError('ENOENT');
                },
                lstatSync: () => makeStat('file'),
                readlinkSync: () => '',
                accessSync: () => undefined,
            };

            const result = findDscInPath(`/usr/bin:${spacedDir}`, 'linux', fsMock);
            assert.deepStrictEqual(result, {
                dscPath: expectedPath,
                dscRoot: spacedDir,
                kind: 'file',
            });
        });

        it('returns undefined when dsc is not found', () => {
            const fsMock: FileSystemLike = {
                statSync: () => {
                    throw makeError('ENOENT');
                },
                lstatSync: () => {
                    throw makeError('ENOENT');
                },
                readlinkSync: () => {
                    throw makeError('ENOENT');
                },
                accessSync: () => {
                    throw makeError('ENOENT');
                },
            };

            assert.strictEqual(findDscInPath('C:\\Windows\\System32', 'win32', fsMock), undefined);
        });
    });
});
