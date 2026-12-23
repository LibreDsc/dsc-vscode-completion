// Copyright (c) LibreDsc.
// Licensed under the MIT License.

/**
 * What the language server and its clients agree on beyond the Language Server Protocol itself.
 * This module has no dependency on the `vscode` API or on the server libraries.
 */

import type { RegistryStatus } from './discovery/resourceRegistry';
import type { SecurityHost } from './language/securityContext';
import type { ResourceInfo } from './types';

/** Notification from the server: what it knows about the dsc installation changed. */
export const STATUS_NOTIFICATION = 'dsc/status';

/** Notification from the server: a log message with its exact level. Sent instead of `window/logMessage` to clients that ask for it. */
export const LOG_NOTIFICATION = 'dsc/log';

/** Request from the client: what it needs to run a document with dsc itself. */
export const RUN_CONTEXT_REQUEST = 'dsc/runContext';

/** Commands the server carries out through `workspace/executeCommand`. Both return a {@link ServerStatus}. */
export const SERVER_COMMANDS = {
    /** Finds dsc again and asks it and every adapter for their resources. */
    refresh: 'dsc.server.refresh',
    /** Forgets everything that was cached and discovers again. */
    clearCache: 'dsc.server.clearCache',
} as const;

/** {@link RegistryStatus} in a form that survives JSON: the time of the last refresh is an ISO 8601 string. */
export interface ServerStatus extends Omit<RegistryStatus, 'lastRefresh'> {
    lastRefresh?: string;
}

export type LogLevel = 'trace' | 'debug' | 'info' | 'warn' | 'error';

export interface LogParams {
    level: LogLevel;
    message: string;
}

export interface RunContextParams {
    /** Resource type names the client wants to know about; unknown ones are left out of the answer. */
    types: string[];
}

export interface RunContextResult {
    status: ServerStatus;
    resources: ResourceInfo[];
    /** How the server, and so dsc when the client starts it, is running. Undefined when it could not be found out. */
    securityHost?: SecurityHost;
}

/** What a client can pass in `initializationOptions`. Everything is optional. */
export interface DscInitializationOptions {
    /** The `dsc` settings section, used until (or instead of) an answer to `workspace/configuration`. */
    settings?: unknown;
    /**
     * The client has the commands that run a document (`dsc.config.*`, `dsc.instance.*`). The
     * server only sends code lenses to clients that say so, because the lenses point at them.
     */
    runCommands?: boolean;
    /** A client command to offer for refreshing resources, instead of {@link SERVER_COMMANDS.refresh}. */
    refreshCommand?: string;
    /** A client command that opens the suggestion list again, attached to suggestions that end where a value is expected. */
    retriggerCommand?: string;
    /** The client handles {@link LOG_NOTIFICATION}. */
    logNotifications?: boolean;
}
