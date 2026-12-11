// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import { execFile } from 'child_process';
import * as path from 'path';
import { SecurityHost } from '../language/securityContext';
import { Log } from '../types';
import { elevatedFromGroups } from './parsers';

/**
 * Finds out whether the extension host runs as administrator (Windows) or as root (Linux, macOS).
 * dsc is started by the extension host and runs the same way, so this is what dsc compares the
 * security context of a document with. It can't change while VS Code is running and is looked up once.
 */
export class SecurityContextProbe {
    private host: Promise<SecurityHost | undefined> | undefined;

    constructor(private readonly log: Log) {}

    /** Undefined when it could not be found out; nothing is checked then. */
    get(): Promise<SecurityHost | undefined> {
        if (!this.host) {
            this.host = this.detect();
        }
        return this.host;
    }

    private async detect(): Promise<SecurityHost | undefined> {
        let host: SecurityHost | undefined;
        if (process.platform === 'win32') {
            const elevated = await this.windowsElevated();
            host = elevated === undefined ? undefined : { elevated, account: 'administrator' };
        } else {
            const uid = process.geteuid?.();
            host = uid === undefined ? undefined : { elevated: uid === 0, account: 'root' };
        }
        if (host) {
            this.log.debug(`VS Code is ${host.elevated ? '' : 'not '}running as ${host.account}`);
        } else {
            this.log.warn('Could not find out whether VS Code is running as administrator; the security context of documents is not checked');
        }
        return host;
    }

    private windowsElevated(): Promise<boolean | undefined> {
        const whoami = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'whoami.exe');
        return new Promise(resolve => {
            execFile(whoami, ['/groups', '/fo', 'csv', '/nh'], { windowsHide: true, timeout: 10000 }, (error, stdout) => {
                if (error) {
                    this.log.debug(`${whoami} failed: ${error.message}`);
                }
                resolve(error ? undefined : elevatedFromGroups(stdout));
            });
        });
    }
}
