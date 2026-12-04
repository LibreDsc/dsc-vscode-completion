// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import * as assert from 'assert';
import { describe, it } from 'mocha';
import configSchema from '../src/data/configSchema.json';
import {
    JsonSchema, alternatives, closestMatch, deref, describeType, editDistance, getSubschema, isClosedObject, listProperties,
    requiredProperties, resolveRef, resolveRefs, schemaTypes,
} from '../src/schemaUtils';
import { registrySchema } from './helpers';

describe('Schema navigation', () => {
    describe('resolveRef', () => {
        it('resolves JSON pointers with escapes', () => {
            const root: JsonSchema = { $defs: { 'a/b': { type: 'string' }, 'c d': { type: 'integer' } } };
            assert.strictEqual(resolveRef('#/$defs/a~1b', root)?.type, 'string');
            assert.strictEqual(resolveRef('#/$defs/c%20d', root)?.type, 'integer');
            assert.strictEqual(resolveRef('#', root), root);
            assert.strictEqual(resolveRef('#/$defs/missing', root), undefined);
        });

        it('resolves references to bundled schemas by $id', () => {
            const root: JsonSchema = {
                $defs: {
                    'https://example.com/schemas/v3/config/document.resource.json': {
                        $id: 'https://example.com/schemas/v3/config/document.resource.json',
                        type: 'object',
                        properties: { name: { type: 'string' } },
                    },
                },
                properties: {
                    absolute: { $ref: 'https://example.com/schemas/v3/config/document.resource.json' },
                    relative: { $ref: '/schemas/v3/config/document.resource.json' },
                    fragment: { $ref: '/schemas/v3/config/document.resource.json#/properties/name' },
                },
            };
            assert.strictEqual(deref(root.properties?.absolute, root)?.type, 'object');
            assert.strictEqual(deref(root.properties?.relative, root)?.type, 'object');
            assert.strictEqual(deref(root.properties?.fragment, root)?.type, 'string');
        });
    });

    describe('recursive schemas', () => {
        const recursive: JsonSchema = {
            $defs: {
                node: { type: 'object', properties: { name: { type: 'string' }, children: { type: 'array', items: { $ref: '#/$defs/node' } } } },
            },
            properties: { root: { $ref: '#/$defs/node' } },
        };

        it('resolveRefs terminates and leaves the recursive reference in place', () => {
            const resolved = resolveRefs(recursive);
            assert.strictEqual(resolved.properties?.root.type, 'object');
            assert.strictEqual(resolved.properties?.root.properties?.children.items?.$ref, '#/$defs/node');
        });

        it('can be navigated to any depth', () => {
            const path = ['root', 'children', 0, 'children', 3, 'children', 1, 'name'];
            assert.strictEqual(getSubschema(recursive, recursive, path)?.type, 'string');
        });

        it('navigates the configuration document schema into nested instances', () => {
            const config = configSchema as unknown as JsonSchema;
            const nested = getSubschema(config, config, ['resources', 0, 'resources', 2, 'directives', 'securityContext']);
            assert.deepStrictEqual(nested?.enum, ['current', 'elevated', 'restricted']);
            assert.strictEqual(getSubschema(config, config, ['parameters', 'anything', 'type'])?.enum?.length, 7);
        });
    });

    describe('getSubschema', () => {
        it('looks through anyOf and oneOf branches', () => {
            assert.strictEqual(getSubschema(registrySchema, registrySchema, ['valueData', 'DWord'])?.type, 'integer');
            assert.strictEqual(getSubschema(registrySchema, registrySchema, ['valueData', 'MultiString', 0])?.type, 'string');
        });

        it('falls back to pattern and additional properties', () => {
            const schema: JsonSchema = {
                type: 'object',
                properties: { known: { type: 'boolean' } },
                patternProperties: { '^x-': { type: 'integer' } },
                additionalProperties: { type: 'string' },
            };
            assert.strictEqual(getSubschema(schema, schema, ['known'])?.type, 'boolean');
            assert.strictEqual(getSubschema(schema, schema, ['x-count'])?.type, 'integer');
            assert.strictEqual(getSubschema(schema, schema, ['other'])?.type, 'string');
        });

        it('matches property names without regard to case', () => {
            assert.strictEqual(getSubschema(registrySchema, registrySchema, ['KEYPATH'])?.type, 'string');
        });

        it('returns undefined where the schema says nothing', () => {
            assert.strictEqual(getSubschema(registrySchema, registrySchema, ['keyPath', 'deeper']), undefined);
            assert.strictEqual(getSubschema(undefined, registrySchema, ['keyPath']), undefined);
        });
    });

    describe('listProperties', () => {
        it('merges properties and requirements across allOf', () => {
            const schema: JsonSchema = {
                $defs: { base: { properties: { id: { type: 'string' } }, required: ['id'] } },
                allOf: [{ $ref: '#/$defs/base' }, { properties: { name: { type: 'string', deprecated: true } } }],
            };
            const properties = listProperties(schema, schema);
            assert.deepStrictEqual(properties.map(prop => [prop.name, prop.required]), [['id', true], ['name', false]]);
            assert.strictEqual(properties[1].deprecated, true);
            assert.deepStrictEqual(requiredProperties(schema, schema), ['id']);
        });

        it('can leave out read-only and $-prefixed properties', () => {
            const all = listProperties(registrySchema, registrySchema).map(prop => prop.name);
            assert.ok(all.includes('_metadata'));
            const writable = listProperties(registrySchema, registrySchema, { skipReadOnly: true, skipDollar: true }).map(prop => prop.name);
            assert.deepStrictEqual(writable, ['keyPath', 'valueName', 'valueData', '_exist']);
        });

        it('only reports an enum when every value is enumerated', () => {
            const properties = listProperties(registrySchema, registrySchema);
            assert.strictEqual(properties.find(prop => prop.name === 'valueData')?.enum, undefined);
            const schema: JsonSchema = { properties: { mode: { anyOf: [{ enum: ['a', 'b'] }, { const: 'c' }, { type: 'null' }] } } };
            assert.deepStrictEqual(listProperties(schema, schema)[0].enum, ['a', 'b', 'c']);
        });
    });

    describe('types', () => {
        it('collects the types a value may have', () => {
            assert.deepStrictEqual([...schemaTypes(registrySchema.properties?.valueData, registrySchema)].sort(), ['null', 'object', 'string']);
            assert.deepStrictEqual([...schemaTypes({ enum: [1, 'a', null] }, {})].sort(), ['integer', 'null', 'string']);
            assert.deepStrictEqual([...schemaTypes({}, {})], []);
        });

        it('describes types for people', () => {
            assert.strictEqual(describeType({ type: ['string', 'null'] }, {}), 'string | null');
            assert.strictEqual(describeType({ type: 'array', items: { type: 'string' } }, {}), 'array of string');
            assert.strictEqual(describeType({ enum: ['a', 'b'] }, {}), 'string');
            assert.strictEqual(describeType(registrySchema.properties?.valueData, registrySchema), 'string | object | null');
            assert.strictEqual(describeType({}, {}), undefined);
        });

        it('knows which objects are closed', () => {
            assert.strictEqual(isClosedObject(registrySchema, registrySchema), true);
            assert.strictEqual(isClosedObject({ type: 'object', properties: {} }, {}), false);
            assert.strictEqual(isClosedObject({ additionalProperties: false, anyOf: [{ additionalProperties: { type: 'string' } }] }, {}), false);
        });

        it('flattens composition keywords', () => {
            const schema: JsonSchema = { type: 'object', anyOf: [{ title: 'a' }, { oneOf: [{ title: 'b' }] }] };
            assert.deepStrictEqual(alternatives(schema, schema).map(candidate => candidate.title), [undefined, 'a', undefined, 'b']);
        });
    });

    describe('suggestions', () => {
        it('measures edit distance', () => {
            assert.strictEqual(editDistance('kitten', 'sitting'), 3);
            assert.strictEqual(editDistance('same', 'same'), 0);
        });

        it('suggests the closest candidate, ignoring case', () => {
            assert.strictEqual(closestMatch('keypath', ['keyPath', 'valueName']), 'keyPath');
            assert.strictEqual(closestMatch('valuName', ['keyPath', 'valueName']), 'valueName');
            assert.strictEqual(closestMatch('completelyDifferent', ['keyPath', 'valueName']), undefined);
            assert.strictEqual(closestMatch('x', []), undefined);
        });
    });
});
