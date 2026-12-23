// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import { DscFunction, DscKnowledge, JsonSchema, PathSegment, isResourceKind } from '../types';
import { getPropertySchema, getSubschema } from '../schemaUtils';
import { Node, Pair, ParsedDocument, YAMLMap, findPair, isMap, isPair, isSeq, keyOf, scalarString, toValue, walk } from './yamlDoc';

/** A resource instance declared in the document. */
export interface InstanceInfo {
    /** Path of the instance mapping, like `['resources', 2]`. */
    path: PathSegment[];
    /** Path of the sequence that holds the instance; instances in the same sequence share a scope. */
    scopePath: PathSegment[];
    map: YAMLMap;
    name?: string;
    type?: string;
    nameNode?: Node;
    typeNode?: Node;
    propertiesPair?: Pair<unknown, unknown>;
}

export interface ParameterInfo {
    name: string;
    pair: Pair<unknown, unknown>;
    type?: string;
    description?: string;
    defaultValue?: unknown;
    hasDefault: boolean;
}

export interface VariableInfo {
    name: string;
    pair: Pair<unknown, unknown>;
    value: unknown;
}

export interface DocModel {
    instances: InstanceInfo[];
    parameters: Map<string, ParameterInfo>;
    variables: Map<string, VariableInfo>;
    userFunctions: DscFunction[];
    copyNames: string[];
}

function samePath(a: PathSegment[], b: PathSegment[]): boolean {
    return a.length === b.length && a.every((segment, index) => segment === b[index]);
}

function isPrefix(prefix: PathSegment[], path: PathSegment[]): boolean {
    return prefix.length <= path.length && prefix.every((segment, index) => segment === path[index]);
}

const DATA_TYPE_KINDS: Record<string, string> = { string: 'String', int: 'Number', bool: 'Boolean', object: 'Object', array: 'Array' };

/**
 * The kind of value, in the terms functions declare their arguments in, that a parameter or
 * output of the given data type holds. Secure types are left out: dsc passes them around wrapped.
 */
export function dataTypeKind(type: string | undefined): string | undefined {
    return type !== undefined && Object.prototype.hasOwnProperty.call(DATA_TYPE_KINDS, type) ? DATA_TYPE_KINDS[type] : undefined;
}

/**
 * Decides whether `properties.resources` of an instance holds nested resource instances. That is
 * the case for group-like resources (Microsoft.DSC/Group, Assertion, the legacy adapter syntax);
 * for anything unknown we look at the shape of the items.
 */
function holdsNestedInstances(type: string | undefined, items: unknown[], knowledge: DscKnowledge | undefined): boolean {
    const resource = type && knowledge ? knowledge.getResource(type) : undefined;
    if (resource) {
        if (!isResourceKind(resource.kind)) {
            return true;
        }
        if (resource.schema && getPropertySchema(resource.schema, resource.schema, 'resources')) {
            // A plain resource that genuinely has a property called `resources`.
            return false;
        }
    }
    const maps = items.filter(isMap);
    return maps.length > 0 && maps.every(item => {
        const itemType = scalarString(findPair(item, 'type')?.value);
        return !!itemType && itemType.includes('/');
    });
}

export function buildModel(parsed: ParsedDocument, knowledge?: DscKnowledge): DocModel {
    const model: DocModel = {
        instances: [],
        parameters: new Map(),
        variables: new Map(),
        userFunctions: [],
        copyNames: [],
    };
    const root = parsed.doc.contents;
    if (!isMap(root)) {
        return model;
    }

    const collectInstances = (seq: unknown, scopePath: PathSegment[], depth: number): void => {
        if (!isSeq(seq) || depth > 16) {
            return;
        }
        seq.items.forEach((item, index) => {
            if (!isMap(item)) {
                return;
            }
            const path = [...scopePath, index];
            const namePair = findPair(item, 'name');
            const typePair = findPair(item, 'type');
            const propertiesPair = findPair(item, 'properties');
            const instance: InstanceInfo = {
                path,
                scopePath,
                map: item,
                name: scalarString(namePair?.value),
                type: scalarString(typePair?.value),
                nameNode: (namePair?.value ?? undefined) as Node | undefined,
                typeNode: (typePair?.value ?? undefined) as Node | undefined,
                propertiesPair,
            };
            model.instances.push(instance);

            const copyName = scalarString(findPair(findPair(item, 'copy')?.value, 'name')?.value);
            if (copyName) {
                model.copyNames.push(copyName);
            }

            collectInstances(findPair(item, 'resources')?.value, [...path, 'resources'], depth + 1);
            const nested = findPair(propertiesPair?.value, 'resources')?.value;
            if (isSeq(nested) && holdsNestedInstances(instance.type, nested.items, knowledge)) {
                collectInstances(nested, [...path, 'properties', 'resources'], depth + 1);
            }
        });
    };
    collectInstances(findPair(root, 'resources')?.value, ['resources'], 0);

    const parameters = findPair(root, 'parameters')?.value;
    if (isMap(parameters)) {
        for (const pair of parameters.items) {
            const name = isPair(pair) ? keyOf(pair) : undefined;
            if (name === undefined) {
                continue;
            }
            const defaultPair = findPair(pair.value, 'defaultValue');
            model.parameters.set(name, {
                name,
                pair,
                type: scalarString(findPair(pair.value, 'type')?.value),
                description: scalarString(findPair(pair.value, 'description')?.value),
                defaultValue: defaultPair ? toValue(parsed, defaultPair.value) : undefined,
                hasDefault: !!defaultPair,
            });
        }
    }

    const variables = findPair(root, 'variables')?.value;
    if (isMap(variables)) {
        for (const pair of variables.items) {
            const name = isPair(pair) ? keyOf(pair) : undefined;
            if (name !== undefined) {
                model.variables.set(name, { name, pair, value: toValue(parsed, pair.value) });
            }
        }
    }

    const functions = findPair(root, 'functions')?.value;
    if (isSeq(functions)) {
        for (const namespaceNode of functions.items) {
            const namespace = scalarString(findPair(namespaceNode, 'namespace')?.value);
            const members = findPair(namespaceNode, 'members')?.value;
            if (!namespace || !isMap(members)) {
                continue;
            }
            for (const member of members.items) {
                const memberName = isPair(member) ? keyOf(member) : undefined;
                if (memberName === undefined) {
                    continue;
                }
                const parameterList = findPair(member.value, 'parameters')?.value;
                const parameters = isSeq(parameterList) ? parameterList.items : [];
                const names = parameters.map(item => scalarString(findPair(item, 'name')?.value) ?? 'value');
                const outputKind = dataTypeKind(scalarString(findPair(findPair(member.value, 'output')?.value, 'type')?.value));
                model.userFunctions.push({
                    name: `${namespace}.${memberName}`,
                    description: 'User-defined function declared in this configuration document.',
                    syntax: `${namespace}.${memberName}( ${names.map(n => `<${n}>`).join(', ')} )`.replace('(  )', '()'),
                    category: ['User'],
                    minArgs: names.length,
                    maxArgs: names.length,
                    acceptedArgOrderedTypes: parameters.map(item => {
                        const kind = dataTypeKind(scalarString(findPair(item, 'type')?.value));
                        return kind ? [kind] : [];
                    }),
                    returnTypes: outputKind ? [outputKind] : undefined,
                    userDefined: true,
                });
            }
        }
    }

    const outputs = findPair(root, 'outputs')?.value;
    if (isMap(outputs)) {
        for (const pair of outputs.items) {
            const copyName = isPair(pair) ? scalarString(findPair(findPair(pair.value, 'copy')?.value, 'name')?.value) : undefined;
            if (copyName) {
                model.copyNames.push(copyName);
            }
        }
    }

    return model;
}

/** The innermost instance that contains `path` (or is addressed by it). */
export function instanceForPath(model: DocModel, path: PathSegment[]): InstanceInfo | undefined {
    let best: InstanceInfo | undefined;
    for (const instance of model.instances) {
        if (isPrefix(instance.path, path) && (!best || instance.path.length > best.path.length)) {
            best = instance;
        }
    }
    return best;
}

export function instanceAtPath(model: DocModel, path: PathSegment[]): InstanceInfo | undefined {
    return model.instances.find(instance => samePath(instance.path, path));
}

/** True when `path` addresses a sequence of resource instances (so its items are instances). */
export function isInstanceScope(model: DocModel, path: PathSegment[]): boolean {
    if (samePath(path, ['resources'])) {
        return true;
    }
    return model.instances.some(instance => samePath(instance.scopePath, path));
}

export interface ResolvedSchema {
    /** Schema of the value at the path, when one could be found. */
    schema?: JsonSchema;
    /** Root schema that `schema` belongs to (needed to resolve `$ref`). */
    root: JsonSchema;
    /** The instance the path is in, if any. */
    instance?: InstanceInfo;
    /** True when the path is inside the `properties` of an instance. */
    inProperties: boolean;
    /** Path below the instance's `properties`, when `inProperties` is set. */
    propertyPath: PathSegment[];
}

function instanceSchema(config: JsonSchema): JsonSchema | undefined {
    return getSubschema(config, config, ['resources', 0]);
}

/**
 * Finds the schema that governs a location in the document. Document-level keys come from the
 * configuration document schema; inside an instance's `properties` the schema of that instance's
 * resource type takes over.
 */
export function resolveSchema(model: DocModel, knowledge: DscKnowledge, path: PathSegment[]): ResolvedSchema {
    const config = knowledge.getConfigSchema();
    let instance = instanceForPath(model, path);

    // A new item being typed in an instance list isn't in the model's list under the same index
    // unless it is a mapping already; treat any item of an instance scope as an instance.
    let instancePath = instance?.path;
    if (!instance || instance.path.length < path.length) {
        for (let length = path.length; length > (instance?.path.length ?? 0); length--) {
            if (typeof path[length - 1] === 'number' && isInstanceScope(model, path.slice(0, length - 1))) {
                instancePath = path.slice(0, length);
                instance = instanceAtPath(model, instancePath);
                break;
            }
        }
    }

    if (!instancePath) {
        return { schema: getSubschema(config, config, path), root: config, inProperties: false, propertyPath: [] };
    }

    const rest = path.slice(instancePath.length);
    if (rest[0] === 'properties') {
        const propertyPath = rest.slice(1);
        const resource = instance?.type ? knowledge.getResource(instance.type) : undefined;
        if (resource?.schema) {
            return {
                schema: getSubschema(resource.schema, resource.schema, propertyPath),
                root: resource.schema,
                instance,
                inProperties: true,
                propertyPath,
            };
        }
        if (propertyPath.length === 0) {
            // No resource schema: `properties` itself is still described by the document schema.
            return { schema: getSubschema(instanceSchema(config), config, rest), root: config, instance, inProperties: true, propertyPath };
        }
        return { schema: undefined, root: config, instance, inProperties: true, propertyPath };
    }

    return { schema: getSubschema(instanceSchema(config), config, rest), root: config, instance, inProperties: false, propertyPath: [] };
}

/**
 * Every value of a `type` key in the document. That is more than the resource types its instances
 * use (the type of a parameter is in there too), which is fine for asking what is known about them
 * before the model can be built.
 */
export function collectTypeNames(parsed: ParsedDocument): string[] {
    const names = new Set<string>();
    walk(parsed, (node, _path, pair) => {
        if (pair && keyOf(pair) === 'type') {
            const value = scalarString(node);
            if (value) {
                names.add(value);
            }
        }
    });
    return [...names];
}
