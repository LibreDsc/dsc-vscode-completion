// Copyright (c) LibreDsc.
// Licensed under the MIT License.

/**
 * What an expression says about the rest of the document: the instance a `reference()` reads,
 * the shape of the state it returns, and the kind of value an argument has.
 */

import { DscFunction, DscKnowledge, JsonSchema, ResourceInfo, isResourceKind } from '../types';
import { getItemSchema, getPropertySchema, hasExactProperty, isClosedObject, jsonTypeOf } from '../schemaUtils';
import { DocModel, dataTypeKind } from './docModel';
import { AccessorNode, CallFrame, CallNode, ExpressionNode, isExpression } from './expressions';

/** A resource instance as `resourceId()` identifies it. */
export interface ResourceRef {
    type: string;
    name: string;
}

/** The instance a `resourceId('type', 'name')` call names, when both arguments are written out. */
export function resourceIdOf(node: ExpressionNode | undefined): ResourceRef | undefined {
    if (node?.kind !== 'call' || node.name !== 'resourceId' || node.accessors.length > 0 || node.args.length !== 2) {
        return undefined;
    }
    const [type, name] = node.args;
    return type.kind === 'string' && name.kind === 'string' ? { type: type.value, name: name.value } : undefined;
}

/** The instance whose state a `reference(resourceId('type', 'name'))` call reads. */
export function referenceTarget(call: CallNode): ResourceRef | undefined {
    return call.name === 'reference' && call.args.length === 1 ? resourceIdOf(call.args[0]) : undefined;
}

/** Like {@link referenceTarget}, for a call in an expression that is still being typed. */
export function referenceTargetOfFrame(frame: CallFrame): ResourceRef | undefined {
    const inner = frame.name === 'reference' ? frame.callArgs[0] : undefined;
    if (!inner || inner.name !== 'resourceId' || inner.argIndex !== 1) {
        return undefined;
    }
    const [type, name] = inner.stringArgs;
    return type !== undefined && name !== undefined ? { type, name } : undefined;
}

export interface ReferencedState {
    resource: ResourceInfo;
    /** Schema of the state `reference()` returns for an instance of the resource. */
    schema: JsonSchema;
}

/**
 * `reference()` returns the state of the instance, which the schema of its resource describes.
 * Groups and adapters return the results of their nested instances instead, so they are left out.
 */
export function referencedState(knowledge: DscKnowledge, type: string): ReferencedState | undefined {
    const resource = knowledge.getResource(type);
    return resource?.schema && isResourceKind(resource.kind) ? { resource, schema: resource.schema } : undefined;
}

export interface AccessorStep {
    accessor: AccessorNode;
    /** Schema of the value the accessor is applied to. */
    parent: JsonSchema;
    /** Schema of the value the accessor selects, when the schema describes it. */
    schema?: JsonSchema;
    /** The accessor names a property that a closed object doesn't have. dsc matches names exactly. */
    unknown: boolean;
}

/** Follows the accessors of a call down the schema of its result, as far as the schema goes. */
export function resolveAccessors(root: JsonSchema, accessors: AccessorNode[]): AccessorStep[] {
    const steps: AccessorStep[] = [];
    let current: JsonSchema | undefined = root;
    for (const accessor of accessors) {
        if (!current) {
            break;
        }
        const parent: JsonSchema = current;
        if (accessor.name !== undefined) {
            const unknown = isClosedObject(parent, root) && !hasExactProperty(parent, root, accessor.name);
            current = unknown ? undefined : getPropertySchema(parent, root, accessor.name);
            steps.push({ accessor, parent, schema: current, unknown });
        } else if (accessor.index !== undefined) {
            current = getItemSchema(parent, root, Math.max(0, accessor.index));
            steps.push({ accessor, parent, schema: current, unknown: false });
        } else {
            break;
        }
    }
    return steps;
}

export interface ArgumentKinds {
    /** The kinds of value the argument can be: `String`, `Number`, `Boolean`, `Object`, `Array`, `Null` or `Lambda`. */
    kinds: string[];
    /** Where the kinds come from when the argument isn't a literal, for the message. */
    origin?: string;
}

/**
 * Functions with more declared return kinds than this hand a value through (`first`, `if`,
 * `coalesce`, `json`, ...). They list the kinds they usually return rather than all they can, so
 * their result is not judged. Functions that compute their result declare one kind, or two.
 */
const MAX_COMPUTED_RETURN_KINDS = 2;

/** `secret()` is declared to return a string but returns whatever the secret extension hands back. */
const OPAQUE_FUNCTIONS = new Set(['secret']);

/**
 * The kinds of value an argument can have, when the document settles that: a literal, a parameter
 * with a declared type, a variable with a literal value, or a call to a function that computes
 * its result. Returns undefined when the value is only known when dsc runs.
 */
export function argumentKinds(
    node: ExpressionNode,
    model: DocModel,
    functions: ReadonlyMap<string, DscFunction>,
    documentScope: boolean,
): ArgumentKinds | undefined {
    if (node.kind !== 'call') {
        if (node.kind === 'string') {
            return { kinds: ['String'] };
        }
        if (node.kind === 'boolean') {
            return { kinds: ['Boolean'] };
        }
        // Placeholders for arguments that didn't parse have no text.
        return node.text ? { kinds: ['Number'] } : undefined;
    }
    if (node.accessors.length > 0) {
        return undefined;
    }

    const first = node.args[0];
    if (node.name === 'parameters' || node.name === 'variables') {
        // Inside a user-defined function `parameters()` reads the function's own parameters.
        if (!documentScope || node.args.length !== 1 || first.kind !== 'string') {
            return undefined;
        }
        if (node.name === 'parameters') {
            const kind = dataTypeKind(model.parameters.get(first.value)?.type);
            return kind ? { kinds: [kind], origin: `parameter '${first.value}'` } : undefined;
        }
        const variable = model.variables.get(first.value);
        if (!variable || variable.value === undefined || isExpression(variable.value)) {
            return undefined;
        }
        return { kinds: [valueKind(variable.value)], origin: `variable '${first.value}'` };
    }

    const returns = functions.get(node.name)?.returnTypes;
    if (!returns || returns.length === 0 || returns.length > MAX_COMPUTED_RETURN_KINDS || OPAQUE_FUNCTIONS.has(node.name)) {
        return undefined;
    }
    return { kinds: returns, origin: `returned by '${node.name}'` };
}

function valueKind(value: unknown): string {
    const type = jsonTypeOf(value);
    if (type === 'integer') {
        return 'Number';
    }
    return type.charAt(0).toUpperCase() + type.slice(1);
}

/** The kinds a function accepts for the argument at `index`; undefined when it doesn't say. */
export function acceptedKinds(fn: DscFunction, index: number): string[] | undefined {
    const ordered = fn.acceptedArgOrderedTypes ?? [];
    const accepted = index < ordered.length ? ordered[index] : fn.remainingArgAcceptedTypes;
    return accepted && accepted.length > 0 ? accepted : undefined;
}
