// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import * as vscode from 'vscode';
import { Log } from './types';

export class Logger implements Log {
    private readonly outputChannel: vscode.LogOutputChannel;

    constructor(name: string) {
        this.outputChannel = vscode.window.createOutputChannel(name, { log: true });
    }

    trace(message: string): void {
        this.outputChannel.trace(message);
    }

    debug(message: string): void {
        this.outputChannel.debug(message);
    }

    info(message: string): void {
        this.outputChannel.info(message);
    }

    warn(message: string): void {
        this.outputChannel.warn(message);
    }

    error(message: string, error?: unknown): void {
        if (error !== undefined) {
            this.outputChannel.error(`${message}: ${error instanceof Error ? error.message : String(error)}`);
        } else {
            this.outputChannel.error(message);
        }
    }

    show(): void {
        this.outputChannel.show();
    }

    dispose(): void {
        this.outputChannel.dispose();
    }
}
