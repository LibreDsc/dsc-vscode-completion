// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import { OffsetRange } from '../types';
import { DocModel, InstanceInfo } from './docModel';
import { Node, ParsedDocument, findPair, rangeOf, scalarString } from './yamlDoc';

/** How the process that starts dsc is running. */
export interface SecurityHost {
    /** True when it runs as administrator on Windows, or as root on Linux and macOS. */
    elevated: boolean;
    /** What the elevated account is called on this platform. */
    account: 'administrator' | 'root';
}

/** A security context that a document, or one instance in it, asks for. */
export interface SecurityRequirement {
    required: 'elevated' | 'restricted';
    /** The instance that sets the requirement; absent when it is set for the whole document. */
    instance?: InstanceInfo;
    /** The `securityContext` key together with its value. */
    range: OffsetRange;
}

/**
 * The security contexts a document requires. dsc reads them from `directives.securityContext` and,
 * deprecated, from `metadata.Microsoft.DSC.securityContext`, both for the document and for every
 * instance, and checks each of them on its own.
 */
export function securityRequirements(parsed: ParsedDocument, model: DocModel): SecurityRequirement[] {
    const found: SecurityRequirement[] = [];
    const collect = (map: unknown, instance: InstanceInfo | undefined): void => {
        const pairs = [
            findPair(findPair(map, 'directives')?.value, 'securityContext'),
            findPair(findPair(findPair(map, 'metadata')?.value, 'Microsoft.DSC')?.value, 'securityContext'),
        ];
        for (const pair of pairs) {
            const required = scalarString(pair?.value);
            const start = rangeOf(pair?.key as Node | undefined)?.start;
            const end = rangeOf(pair?.value as Node | undefined)?.end;
            if ((required === 'elevated' || required === 'restricted') && start !== undefined && end !== undefined) {
                found.push({ required, instance, range: { start, end } });
            }
        }
    };
    collect(parsed.doc.contents, undefined);
    model.instances.forEach(instance => collect(instance.map, instance));
    return found;
}

/** The requirements that dsc would refuse to run under when started from `host`. */
export function unmetSecurityRequirements(parsed: ParsedDocument, model: DocModel, host: SecurityHost): SecurityRequirement[] {
    return securityRequirements(parsed, model).filter(requirement => (requirement.required === 'elevated') !== host.elevated);
}

/** Says what `subject` requires and how VS Code runs instead. */
export function securityMismatch(subject: string, required: 'elevated' | 'restricted', host: SecurityHost): string {
    return required === 'elevated'
        ? `${subject} must be run as ${host.account}, and VS Code isn't running as ${host.account}.`
        : `${subject} must not be run as ${host.account}, and VS Code is running as ${host.account}.`;
}

/** Says how to start VS Code so that a document with this requirement can be run. */
export function securityRemedy(required: 'elevated' | 'restricted', host: SecurityHost): string {
    return required === 'elevated'
        ? `Start VS Code as ${host.account}`
        : `Start VS Code without ${host.account} rights`;
}
