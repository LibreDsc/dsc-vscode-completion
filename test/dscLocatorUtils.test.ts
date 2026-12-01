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
    isWindowsAppsAliasDir,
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
    describe('isWindowsAppsAliasDir', () => {
        it('matches standard WindowsApps path', () => {
            assert.strictEqual(
                isWindowsAppsAliasDir('C:\\Users\\alice\\AppData\\Local\\Microsoft\\WindowsApps'),
                true
            );
        });

        it('matches case-insensitively and with trailing backslash', () => {
            assert.strictEqual(
                isWindowsAppsAliasDir('c:\\users\\alice\\appdata\\local\\microsoft\\windowsapps\\'),
                true
            );
        });

        it('does not match MSIX package install folder or regular directories', () => {
            assert.strictEqual(
                isWindowsAppsAliasDir('C:\\Program Files\\WindowsApps\\Microsoft.DesiredStateConfiguration_3.2.3.0_x64__8wekyb3d8bbwe'),
                false
            );
            assert.strictEqual(isWindowsAppsAliasDir('C:\\tools\\dsc'), false);
        });
    });

    describe('isExecutableAvailable', () => {
        it('returns true for a regular file on win32', () => {
            const fsMock: FileSystemLike = {
                statSync: () => makeStat('file'),
                lstatSync: () => makeStat('file'),
                accessSync: () => undefined,
            };
            assert.strictEqual(isExecutableAvailable('C:\\dsc\\dsc.exe', 'win32', fsMock), true);
        });

        it('returns false for a directory named dsc.exe', () => {
            const fsMock: FileSystemLike = {
                statSync: () => makeStat('directory'),
                lstatSync: () => makeStat('directory'),
                accessSync: () => undefined,
            };
            assert.strictEqual(isExecutableAvailable('C:\\dsc\\dsc.exe', 'win32', fsMock), false);
        });

        it('returns false on linux when file is not executable', () => {
            const fsMock: FileSystemLike = {
                statSync: () => makeStat('file'),
                lstatSync: () => makeStat('file'),
                accessSync: () => {
                    throw makeError('EACCES');
                },
            };
            assert.strictEqual(isExecutableAvailable('/usr/local/bin/dsc', 'linux', fsMock), false);
        });

        it('returns true on win32 for MSIX App Execution Alias (statSync EACCES + lstatSync symlink + accessSync ok)', () => {
            const fsMock: FileSystemLike = {
                statSync: () => {
                    throw makeError('EACCES');
                },
                lstatSync: () => makeStat('symlink'),
                accessSync: () => undefined,
            };
            assert.strictEqual(
                isExecutableAvailable('C:\\Users\\alice\\AppData\\Local\\Microsoft\\WindowsApps\\dsc.exe', 'win32', fsMock),
                true
            );
        });

        it('returns true on win32 when statSync throws ENOTSUP or EINVAL for an AppExecLink', () => {
            for (const code of ['ENOTSUP', 'EINVAL']) {
                const fsMock: FileSystemLike = {
                    statSync: () => {
                        throw makeError(code);
                    },
                    lstatSync: () => makeStat('symlink'),
                    accessSync: () => undefined,
                };
                assert.strictEqual(
                    isExecutableAvailable('C:\\Users\\alice\\AppData\\Local\\Microsoft\\WindowsApps\\dsc.exe', 'win32', fsMock),
                    true
                );
            }
        });

        it('returns false on win32 when statSync throws EACCES on a non-symlink file', () => {
            const fsMock: FileSystemLike = {
                statSync: () => {
                    throw makeError('EACCES');
                },
                lstatSync: () => makeStat('file'),
                accessSync: () => undefined,
            };
            assert.strictEqual(isExecutableAvailable('C:\\locked\\dsc.exe', 'win32', fsMock), false);
        });

        it('returns false on win32 when accessSync fails on a broken symlink', () => {
            const fsMock: FileSystemLike = {
                statSync: () => {
                    throw makeError('EACCES');
                },
                lstatSync: () => makeStat('symlink'),
                accessSync: () => {
                    throw makeError('ENOENT');
                },
            };
            assert.strictEqual(isExecutableAvailable('C:\\broken\\dsc.exe', 'win32', fsMock), false);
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
                accessSync: () => undefined,
            };

            const result = findDscInPath('C:\\Windows\\System32;C:\\Program Files\\dsc', 'win32', fsMock);
            assert.deepStrictEqual(result, {
                dscPath: 'C:\\Program Files\\dsc\\dsc.exe',
                dscRoot: 'C:\\Program Files\\dsc',
            });
        });

        it('finds MSIX dsc.exe in WindowsApps and omits dscRoot', () => {
            const aliasPath = 'C:\\Users\\alice\\AppData\\Local\\Microsoft\\WindowsApps\\dsc.exe';
            const fsMock: FileSystemLike = {
                statSync: (p) => {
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
                accessSync: (p) => {
                    if (p !== aliasPath) {
                        throw makeError('ENOENT');
                    }
                },
            };

            const result = findDscInPath(
                '; "C:\\Users\\alice\\AppData\\Local\\Microsoft\\WindowsApps" ;C:\\other;',
                'win32',
                fsMock
            );
            assert.deepStrictEqual(result, {
                dscPath: aliasPath,
                dscRoot: undefined,
            });
        });

        it('respects PATH precedence and stops at first match', () => {
            const firstPath = 'C:\\first\\dsc.exe';
            const secondPath = 'C:\\Users\\alice\\AppData\\Local\\Microsoft\\WindowsApps\\dsc.exe';
            const fsMock: FileSystemLike = {
                statSync: (p) => {
                    if (p === firstPath) {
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
            });
        });

        it('finds dsc on POSIX PATH', () => {
            const fsMock: FileSystemLike = {
                statSync: (p) => {
                    if (p === '/usr/local/bin/dsc') {
                        return makeStat('file');
                    }
                    throw makeError('ENOENT');
                },
                lstatSync: () => makeStat('file'),
                accessSync: () => undefined,
            };

            const result = findDscInPath('/usr/bin:/usr/local/bin', 'linux', fsMock);
            assert.deepStrictEqual(result, {
                dscPath: '/usr/local/bin/dsc',
                dscRoot: '/usr/local/bin',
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
                accessSync: () => {
                    throw makeError('ENOENT');
                },
            };

            assert.strictEqual(findDscInPath('C:\\Windows\\System32', 'win32', fsMock), undefined);
        });
    });
});
