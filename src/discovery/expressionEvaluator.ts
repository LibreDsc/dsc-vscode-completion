// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import * as path from 'path';
import { EvaluationPlan, EvaluationRequest, describeValue, explainFailure, planEvaluation, resolvedValue } from '../language/evaluation';
import { ParsedDocument } from '../language/yamlDoc';
import { Log } from '../types';
import { DscCli } from './dscCli';
import { findParametersFile, readParameterValues } from './parametersFile';
import { traceMessage } from './parsers';
import { ResourceRegistry } from './resourceRegistry';

/** A hover waits for the answer, so a dsc that doesn't give one is not waited for long. */
const TIMEOUT_MS = 5000;
const MAX_CACHE_ENTRIES = 256;

type Outcome = { value: unknown } | { failure: string } | { secure: true };

/**
 * Works out the value of an expression with `dsc config resolve`, which invokes no resource and
 * changes nothing. Answers are kept, because the same expression is hovered again and again.
 */
export class ExpressionEvaluator {
    private readonly cache = new Map<string, Outcome>();
    private readonly running = new Map<string, Promise<Outcome | undefined>>();

    constructor(
        private readonly log: Log,
        private readonly cli: DscCli,
        private readonly registry: ResourceRegistry,
    ) {}

    /**
     * Markdown that says what the value is, or why it can't be shown. Undefined when there is
     * nothing to say, which includes a dsc that has no `config resolve`.
     *
     * @param documentPath The file the document is saved as. A parameters file next to it is used.
     */
    async describe(parsed: ParsedDocument, request: EvaluationRequest, documentPath: string | undefined): Promise<string | undefined> {
        const status = this.registry.getStatus();
        if (!status.canResolve || !status.dscPath) {
            return undefined;
        }

        const parametersFile = documentPath && request.scope.length === 0 ? findParametersFile(documentPath) : undefined;
        let values: Record<string, unknown> | undefined;
        if (parametersFile) {
            try {
                values = await readParameterValues(parametersFile);
            } catch (error) {
                this.log.debug(`Could not read ${parametersFile}: ${error instanceof Error ? error.message : String(error)}`);
            }
        }

        const plan = planEvaluation(parsed, request, values);
        if (plan.kind === 'none') {
            return undefined;
        }
        if (plan.kind === 'unknown') {
            return `Value: ${plan.reason}`;
        }

        const key = [status.dscPath, status.dscVersion ?? '', plan.config, plan.parameters ?? ''].join('\u0000');
        const outcome = await this.outcome(key, plan, documentPath ? path.dirname(documentPath) : undefined);
        if (!outcome) {
            return undefined;
        }
        if ('failure' in outcome) {
            return `Value: ${explainFailure(outcome.failure)}`;
        }
        if ('secure' in outcome) {
            return 'Value: hidden, because it holds a secure value.';
        }
        const text = describeValue(outcome.value);
        return plan.parameters && parametersFile ? `${text}\n\n*Parameters: ${path.basename(parametersFile)}*` : text;
    }

    private outcome(key: string, plan: EvaluationPlan & { kind: 'run' }, cwd: string | undefined): Promise<Outcome | undefined> {
        const cached = this.cache.get(key);
        if (cached) {
            // Keep what is asked for most.
            this.cache.delete(key);
            this.cache.set(key, cached);
            return Promise.resolve(cached);
        }
        let running = this.running.get(key);
        if (!running) {
            // A hover that is no longer wanted doesn't stop the run: the answer is there for the next one.
            running = this.run(plan, cwd)
                .then(outcome => {
                    if (outcome) {
                        this.cache.set(key, outcome);
                        while (this.cache.size > MAX_CACHE_ENTRIES) {
                            const oldest = this.cache.keys().next().value;
                            if (oldest === undefined) {
                                break;
                            }
                            this.cache.delete(oldest);
                        }
                    }
                    return outcome;
                })
                .finally(() => this.running.delete(key));
            this.running.set(key, running);
        }
        return running;
    }

    private async run(plan: EvaluationPlan & { kind: 'run' }, cwd: string | undefined): Promise<Outcome | undefined> {
        const args = ['--trace-level', 'error', '--trace-format', 'plaintext', 'config'];
        if (plan.parameters) {
            args.push('--parameters', plan.parameters);
        }
        args.push('resolve', '--file', '-', '--output-format', 'json');
        try {
            const result = await this.cli.run(args, { input: plan.config, cwd, timeout: TIMEOUT_MS });
            if (result.timedOut) {
                this.log.debug('dsc config resolve took too long to work out an expression');
                return undefined;
            }
            try {
                const resolved = resolvedValue(JSON.parse(result.stdout));
                if (resolved.found) {
                    return resolved.secure ? { secure: true } : { value: resolved.value };
                }
            } catch {
                // Not a document: dsc stopped, and said why on standard error.
            }
            const reason = result.stderr.trim().split(/\r?\n/).filter(line => line.length > 0).pop();
            return { failure: reason ? traceMessage(reason) : `dsc exited with code ${result.code}` };
        } catch (error) {
            this.log.debug(`dsc config resolve could not be run: ${error instanceof Error ? error.message : String(error)}`);
            return undefined;
        }
    }
}
