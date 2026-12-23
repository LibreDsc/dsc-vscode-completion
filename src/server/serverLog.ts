// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import { Connection } from 'vscode-languageserver';
import { LOG_NOTIFICATION, LogLevel, LogParams } from '../protocol';
import { Log } from '../types';

/**
 * Sends log messages to the client. Nothing is ever written to standard output: when the server
 * is started with `--stdio`, that stream carries the protocol.
 */
export class ConnectionLog implements Log {
    /**
     * @param exactLevels Whether the client takes `dsc/log` notifications. Other clients get
     * `window/logMessage`, which has no trace level; trace messages arrive there as debug.
     */
    constructor(
        private readonly connection: Connection,
        private readonly exactLevels: () => boolean,
    ) {}

    private send(level: LogLevel, message: string): void {
        try {
            if (this.exactLevels()) {
                const params: LogParams = { level, message };
                void this.connection.sendNotification(LOG_NOTIFICATION, params);
                return;
            }
            switch (level) {
                case 'error':
                    this.connection.console.error(message);
                    break;
                case 'warn':
                    this.connection.console.warn(message);
                    break;
                case 'info':
                    this.connection.console.info(message);
                    break;
                default:
                    this.connection.console.debug(message);
                    break;
            }
        } catch {
            // The connection is gone; there is nobody left to tell.
        }
    }

    trace(message: string): void {
        this.send('trace', message);
    }

    debug(message: string): void {
        this.send('debug', message);
    }

    info(message: string): void {
        this.send('info', message);
    }

    warn(message: string): void {
        this.send('warn', message);
    }

    error(message: string, error?: unknown): void {
        this.send('error', error !== undefined ? `${message}: ${error instanceof Error ? error.message : String(error)}` : message);
    }
}
