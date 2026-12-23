// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import * as vscode from 'vscode';
import { LogLevel } from './protocol';
import { Log } from './types';

export class Logger implements Log {
    /** The output channel; the language client writes what the server logs to it as well. */
    readonly channel: vscode.LogOutputChannel;

    constructor(name: string) {
        this.channel = vscode.window.createOutputChannel(name, { log: true });
    }

    trace(message: string): void {
        this.channel.trace(message);
    }

    debug(message: string): void {
        this.channel.debug(message);
    }

    info(message: string): void {
        this.channel.info(message);
    }

    warn(message: string): void {
        this.channel.warn(message);
    }

    error(message: string, error?: unknown): void {
        if (error !== undefined) {
            this.channel.error(`${message}: ${error instanceof Error ? error.message : String(error)}`);
        } else {
            this.channel.error(message);
        }
    }

    /** Writes a message that arrived with its level, such as one from the language server. */
    write(level: LogLevel, message: string): void {
        switch (level) {
            case 'trace':
                this.channel.trace(message);
                break;
            case 'debug':
                this.channel.debug(message);
                break;
            case 'warn':
                this.channel.warn(message);
                break;
            case 'error':
                this.channel.error(message);
                break;
            default:
                this.channel.info(message);
                break;
        }
    }

    show(): void {
        this.channel.show();
    }

    dispose(): void {
        this.channel.dispose();
    }
}
