// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ExecutableKind, findDscInPath, resolveExecutableKind } from '../dscLocatorUtils';
import { Log } from '../types';

type Executable = ExecutableKind | undefined;

function isDirectory(candidate: string): boolean {
    try {
        return fs.statSync(candidate).isDirectory();
    } catch {
        return false;
    }
}

/** Finds the dsc executable: the `dsc.path` setting first, then PATH. */
export class DscLocator {
    private located: { path: string | undefined; kind: Executable } | undefined;

    constructor(
        private readonly log: Log,
        private readonly configuredPath: () => string | undefined,
    ) {}

    /** Forgets the located executable, for when the setting or the environment changed. */
    reset(): void {
        this.located = undefined;
    }

    find(): string | undefined {
        if (!this.located) {
            this.located = this.locate();
        }
        return this.located.path;
    }

    /**
     * Directory of the executable, where the built-in resource manifests live. Undefined when dsc
     * was found through an App Execution Alias: the alias sits in a folder of shortcuts, not in
     * the installation. (dsc reports the real directories of its resources itself.)
     */
    getRoot(): string | undefined {
        const dscPath = this.find();
        return dscPath && this.located?.kind === 'file' ? path.dirname(dscPath) : undefined;
    }

    private locate(): { path: string | undefined; kind: Executable } {
        const executable = process.platform === 'win32' ? 'dsc.exe' : 'dsc';

        const configured = this.configuredPath()?.trim();
        if (configured) {
            const expanded = configured.startsWith('~') ? path.join(os.homedir(), configured.slice(1)) : configured;
            const candidate = isDirectory(expanded) ? path.join(expanded, executable) : expanded;
            const kind = resolveExecutableKind(candidate);
            if (kind) {
                this.log.debug(`Using dsc from the dsc.path setting: ${candidate}`);
                return { path: candidate, kind };
            }
            this.log.warn(`The dsc.path setting points to '${configured}', which is not a dsc executable. Falling back to PATH.`);
        }

        const location = findDscInPath(process.env.PATH || '');
        if (location) {
            this.log.debug(`Found dsc at: ${location.dscPath}${location.kind === 'alias' ? ' (App Execution Alias)' : ''}`);
            return { path: location.dscPath, kind: location.kind };
        }

        this.log.warn('The dsc executable was not found in PATH. Install Microsoft DSC or set dsc.path.');
        return { path: undefined, kind: undefined };
    }
}
