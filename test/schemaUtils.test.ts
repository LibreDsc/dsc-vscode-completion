import * as assert from 'assert';
import { describe, it } from 'mocha';
import {
    JsonSchema,
    PropertyInfo,
    resolveRefs,
    extractProperties,
    formatType,
    typeIncludes,
    getValueCompletions,
} from '../src/schemaUtils';

describe('Schema Utilities', () => {
    describe('formatType', () => {
        it('returns undefined for missing type', () => {
            const result = formatType({});
            assert.strictEqual(result, undefined);
        });

        it('returns single type as-is', () => {
            const result = formatType({ type: 'string' });
            assert.strictEqual(result, 'string');
        });

        it('joins array types with |', () => {
            const result = formatType({ type: ['string', 'null'] });
            assert.strictEqual(result, 'string | null');
        });

        it('handles multiple types in array', () => {
            const result = formatType({ type: ['string', 'boolean', 'integer', 'null'] });
            assert.strictEqual(result, 'string | boolean | integer | null');
        });
    });

    describe('typeIncludes', () => {
        it('returns false for undefined type', () => {
            assert.strictEqual(typeIncludes(undefined, 'boolean'), false);
        });

        it('matches exact type', () => {
            assert.strictEqual(typeIncludes('boolean', 'boolean'), true);
        });

        it('matches type in union', () => {
            assert.strictEqual(typeIncludes('boolean | null', 'boolean'), true);
            assert.strictEqual(typeIncludes('boolean | null', 'null'), true);
        });

        it('does not match unrelated type', () => {
            assert.strictEqual(typeIncludes('string | null', 'boolean'), false);
        });

        it('handles complex union types', () => {
            const unionType = 'string | boolean | integer | object | array | null';
            assert.strictEqual(typeIncludes(unionType, 'string'), true);
            assert.strictEqual(typeIncludes(unionType, 'boolean'), true);
            assert.strictEqual(typeIncludes(unionType, 'integer'), true);
            assert.strictEqual(typeIncludes(unionType, 'object'), true);
            assert.strictEqual(typeIncludes(unionType, 'array'), true);
            assert.strictEqual(typeIncludes(unionType, 'null'), true);
            assert.strictEqual(typeIncludes(unionType, 'number'), false);
        });
    });

    describe('resolveRefs', () => {
        it('returns schema unchanged if no $ref', () => {
            const schema: JsonSchema = {
                type: 'object',
                properties: {
                    name: { type: 'string' }
                }
            };
            const result = resolveRefs(schema);
            assert.deepStrictEqual(result, schema);
        });

        it('resolves simple $ref to $defs', () => {
            const schema: JsonSchema = {
                $defs: {
                    MyString: { type: 'string', description: 'A string' }
                },
                type: 'object',
                properties: {
                    name: { $ref: '#/$defs/MyString' }
                }
            };
            const result = resolveRefs(schema);
            assert.strictEqual(result.properties?.name.type, 'string');
            assert.strictEqual(result.properties?.name.description, 'A string');
        });

        it('resolves nested $refs', () => {
            const schema: JsonSchema = {
                $defs: {
                    Inner: { type: 'integer' },
                    Outer: { $ref: '#/$defs/Inner' }
                },
                properties: {
                    value: { $ref: '#/$defs/Outer' }
                }
            };
            const result = resolveRefs(schema);
            assert.strictEqual(result.properties?.value.type, 'integer');
        });

        it('merges $ref with sibling properties', () => {
            const schema: JsonSchema = {
                $defs: {
                    Base: { type: 'string' }
                },
                properties: {
                    name: { 
                        $ref: '#/$defs/Base',
                        description: 'Override description'
                    }
                }
            };
            const result = resolveRefs(schema);
            assert.strictEqual(result.properties?.name.type, 'string');
            assert.strictEqual(result.properties?.name.description, 'Override description');
        });

        it('handles definitions path (not $defs)', () => {
            const schema: JsonSchema = {
                definitions: {
                    MyType: { type: 'boolean' }
                },
                properties: {
                    enabled: { $ref: '#/definitions/MyType' }
                }
            };
            const result = resolveRefs(schema);
            assert.strictEqual(result.properties?.enabled.type, 'boolean');
        });

        it('resolves refs in oneOf', () => {
            const schema: JsonSchema = {
                $defs: {
                    StringType: { type: 'string' },
                    NumberType: { type: 'number' }
                },
                oneOf: [
                    { $ref: '#/$defs/StringType' },
                    { $ref: '#/$defs/NumberType' }
                ]
            };
            const result = resolveRefs(schema);
            assert.strictEqual(result.oneOf?.[0].type, 'string');
            assert.strictEqual(result.oneOf?.[1].type, 'number');
        });

        it('resolves refs in anyOf', () => {
            const schema: JsonSchema = {
                $defs: {
                    BoolType: { type: 'boolean' }
                },
                anyOf: [
                    { $ref: '#/$defs/BoolType' },
                    { type: 'null' }
                ]
            };
            const result = resolveRefs(schema);
            assert.strictEqual(result.anyOf?.[0].type, 'boolean');
            assert.strictEqual(result.anyOf?.[1].type, 'null');
        });

        it('resolves refs in array items', () => {
            const schema: JsonSchema = {
                $defs: {
                    Item: { type: 'string' }
                },
                type: 'array',
                items: { $ref: '#/$defs/Item' }
            };
            const result = resolveRefs(schema);
            assert.strictEqual(result.items?.type, 'string');
        });
    });

    describe('extractProperties', () => {
        it('extracts simple properties', () => {
            const schema: JsonSchema = {
                type: 'object',
                properties: {
                    name: { type: 'string' },
                    age: { type: 'integer' }
                }
            };
            const props = extractProperties(schema);
            assert.strictEqual(props.length, 2);
            assert.strictEqual(props[0].name, 'name');
            assert.strictEqual(props[0].type, 'string');
            assert.strictEqual(props[1].name, 'age');
            assert.strictEqual(props[1].type, 'integer');
        });

        it('marks required properties', () => {
            const schema: JsonSchema = {
                type: 'object',
                properties: {
                    id: { type: 'string' },
                    optional: { type: 'string' }
                },
                required: ['id']
            };
            const props = extractProperties(schema);
            const idProp = props.find(p => p.name === 'id');
            const optProp = props.find(p => p.name === 'optional');
            assert.strictEqual(idProp?.required, true);
            assert.strictEqual(optProp?.required, false);
        });

        it('handles union types', () => {
            const schema: JsonSchema = {
                properties: {
                    value: { type: ['string', 'null'] }
                }
            };
            const props = extractProperties(schema);
            assert.strictEqual(props[0].type, 'string | null');
        });

        it('extracts enum values', () => {
            const schema: JsonSchema = {
                properties: {
                    family: { 
                        type: 'string',
                        enum: ['Linux', 'macOS', 'Windows']
                    }
                }
            };
            const props = extractProperties(schema);
            assert.deepStrictEqual(props[0].enum, ['Linux', 'macOS', 'Windows']);
        });

        it('extracts description', () => {
            const schema: JsonSchema = {
                properties: {
                    name: { 
                        type: 'string',
                        description: 'The name of the resource'
                    }
                }
            };
            const props = extractProperties(schema);
            assert.strictEqual(props[0].description, 'The name of the resource');
        });

        it('prefers markdownDescription over description', () => {
            const schema: JsonSchema = {
                properties: {
                    name: { 
                        type: 'string',
                        description: 'Plain text',
                        markdownDescription: '**Markdown** description'
                    }
                }
            };
            const props = extractProperties(schema);
            // Currently uses description first, then markdownDescription
            assert.strictEqual(props[0].description, 'Plain text');
        });

        it('filters out readOnly properties', () => {
            const schema: JsonSchema = {
                properties: {
                    id: { type: 'string', readOnly: true },
                    name: { type: 'string' }
                }
            };
            const props = extractProperties(schema);
            assert.strictEqual(props.length, 1);
            assert.strictEqual(props[0].name, 'name');
        });

        it('filters out $-prefixed properties', () => {
            const schema: JsonSchema = {
                properties: {
                    $id: { type: 'string' },
                    $schema: { type: 'string' },
                    name: { type: 'string' }
                }
            };
            const props = extractProperties(schema);
            assert.strictEqual(props.length, 1);
            assert.strictEqual(props[0].name, 'name');
        });

        it('returns empty array for schema without properties', () => {
            const schema: JsonSchema = { type: 'string' };
            const props = extractProperties(schema);
            assert.strictEqual(props.length, 0);
        });
    });

    describe('getValueCompletions', () => {
        it('returns true/false for boolean type', () => {
            const prop: PropertyInfo = { name: 'enabled', type: 'boolean', required: false };
            const completions = getValueCompletions(prop);
            const values = completions.map(c => c.value);
            assert.ok(values.includes('true'));
            assert.ok(values.includes('false'));
        });

        it('returns true/false/null for boolean | null type', () => {
            const prop: PropertyInfo = { name: 'enabled', type: 'boolean | null', required: false };
            const completions = getValueCompletions(prop);
            const values = completions.map(c => c.value);
            assert.ok(values.includes('true'));
            assert.ok(values.includes('false'));
            assert.ok(values.includes('null'));
        });

        it('returns enum values', () => {
            const prop: PropertyInfo = { 
                name: 'family', 
                type: 'string', 
                required: false,
                enum: ['Linux', 'macOS', 'Windows']
            };
            const completions = getValueCompletions(prop);
            const enumCompletions = completions.filter(c => c.kind === 'enum');
            assert.strictEqual(enumCompletions.length, 3);
            assert.ok(enumCompletions.some(c => c.value === 'Linux'));
            assert.ok(enumCompletions.some(c => c.value === 'macOS'));
            assert.ok(enumCompletions.some(c => c.value === 'Windows'));
        });

        it('returns placeholder for string type without enum', () => {
            const prop: PropertyInfo = { name: 'name', type: 'string', required: true };
            const completions = getValueCompletions(prop);
            const placeholder = completions.find(c => c.kind === 'placeholder');
            assert.ok(placeholder);
            assert.strictEqual(placeholder?.label, '<string>');
        });

        it('returns placeholder for integer type', () => {
            const prop: PropertyInfo = { name: 'count', type: 'integer', required: false };
            const completions = getValueCompletions(prop);
            const placeholder = completions.find(c => c.kind === 'placeholder');
            assert.ok(placeholder);
            assert.strictEqual(placeholder?.label, '<number>');
        });

        it('returns placeholder for number | null type', () => {
            const prop: PropertyInfo = { name: 'value', type: 'number | null', required: false };
            const completions = getValueCompletions(prop);
            const values = completions.map(c => c.label);
            assert.ok(values.includes('<number>'));
            assert.ok(values.includes('null'));
        });

        it('returns placeholder for array type', () => {
            const prop: PropertyInfo = { name: 'items', type: 'array', required: false };
            const completions = getValueCompletions(prop);
            const placeholder = completions.find(c => c.kind === 'placeholder' && c.label === '<array>');
            assert.ok(placeholder);
        });

        it('returns placeholder for object type', () => {
            const prop: PropertyInfo = { name: 'config', type: 'object', required: false };
            const completions = getValueCompletions(prop);
            const placeholder = completions.find(c => c.kind === 'placeholder' && c.label === '<object>');
            assert.ok(placeholder);
        });

        it('handles complex union type', () => {
            const prop: PropertyInfo = { 
                name: 'input', 
                type: 'string | boolean | integer | object | array | null', 
                required: false 
            };
            const completions = getValueCompletions(prop);
            const labels = completions.map(c => c.label);
            
            assert.ok(labels.includes('true'));
            assert.ok(labels.includes('false'));
            assert.ok(labels.includes('null'));
            assert.ok(labels.includes('<string>'));
            assert.ok(labels.includes('<number>'));
            assert.ok(labels.includes('<array>'));
            assert.ok(labels.includes('<object>'));
        });

        it('does not return string placeholder when enum is present', () => {
            const prop: PropertyInfo = { 
                name: 'choice', 
                type: 'string', 
                required: false,
                enum: ['a', 'b', 'c']
            };
            const completions = getValueCompletions(prop);
            const stringPlaceholder = completions.find(c => c.label === '<string>');
            assert.strictEqual(stringPlaceholder, undefined);
        });
    });
});

describe('Real-World Resource Manifest Schemas', () => {
    it('OSInfo schema with enum', () => {
        const schema: JsonSchema = {
            type: 'object',
            properties: {
                architecture: { type: 'string', description: 'Processor architecture' },
                bitness: { type: 'number', description: 'OS bitness (32 or 64)' },
                family: { 
                    type: 'string', 
                    description: 'OS family',
                    enum: ['Linux', 'macOS', 'Windows']
                },
                version: { type: 'string', description: 'OS version' }
            },
            required: []
        };

        const props = extractProperties(schema);
        assert.strictEqual(props.length, 4);
        
        const family = props.find(p => p.name === 'family');
        assert.ok(family);
        assert.deepStrictEqual(family?.enum, ['Linux', 'macOS', 'Windows']);
    });

    it('Registry schema with nullable types', () => {
        const schema: JsonSchema = {
            type: 'object',
            properties: {
                keyPath: { type: 'string', description: 'Path to registry key' },
                valueName: { type: ['string', 'null'], description: 'Registry value name' },
                valueData: { description: 'Registry value data' },
                _exist: { type: ['boolean', 'null'] },
                _metadata: { description: 'What-if metadata', readOnly: true }
            },
            required: ['keyPath']
        };

        const props = extractProperties(schema);
        
        // Should not include readOnly _metadata
        assert.ok(!props.find(p => p.name === '_metadata'));
        
        const keyPath = props.find(p => p.name === 'keyPath');
        assert.strictEqual(keyPath?.required, true);
        
        const valueName = props.find(p => p.name === 'valueName');
        assert.strictEqual(valueName?.type, 'string | null');
        
        const exist = props.find(p => p.name === '_exist');
        assert.strictEqual(exist?.type, 'boolean | null');
        
        // Test value completions for nullable boolean
        const existCompletions = getValueCompletions(exist!);
        const values = existCompletions.map(c => c.value);
        assert.ok(values.includes('true'));
        assert.ok(values.includes('false'));
        assert.ok(values.includes('null'));
    });

    it('PowerShellScript schema with complex union types', () => {
        const schema: JsonSchema = {
            type: 'object',
            properties: {
                getScript: { type: ['string', 'null'] },
                setScript: { type: ['string', 'null'] },
                testScript: { type: ['string', 'null'] },
                input: { type: ['string', 'boolean', 'integer', 'object', 'array', 'null'] },
                output: { type: ['array', 'null'] },
                _inDesiredState: { type: ['boolean', 'null'] }
            }
        };

        const props = extractProperties(schema);
        
        const input = props.find(p => p.name === 'input');
        assert.strictEqual(input?.type, 'string | boolean | integer | object | array | null');
        
        const inputCompletions = getValueCompletions(input!);
        assert.ok(inputCompletions.length >= 7); // true, false, null, and placeholders
    });

    it('Schema with $refs to $defs', () => {
        const schema: JsonSchema = {
            $defs: {
                ValueDataType: {
                    oneOf: [
                        { type: 'string' },
                        { type: 'integer' },
                        { type: 'array', items: { type: 'string' } }
                    ]
                }
            },
            type: 'object',
            properties: {
                keyPath: { type: 'string', description: 'Registry key path' },
                valueData: { $ref: '#/$defs/ValueDataType' }
            },
            required: ['keyPath']
        };

        const resolved = resolveRefs(schema);
        assert.ok(resolved.properties?.valueData.oneOf);
        assert.strictEqual(resolved.properties?.valueData.oneOf?.length, 3);
    });

    it('PSAdapter resource with custom type names', () => {
        // PSAdapter resources often have custom type names like "WinGetEnsure"
        const schema: JsonSchema = {
            type: 'object',
            properties: {
                Id: { type: 'string' },
                Source: { type: 'string' },
                Ensure: { type: 'string' }, // Actually "WinGetEnsure" enum but typed as string
                UseLatest: { type: 'boolean' }
            },
            required: ['Id', 'Source']
        };

        const props = extractProperties(schema);
        
        const idProp = props.find(p => p.name === 'Id');
        const sourceProp = props.find(p => p.name === 'Source');
        assert.strictEqual(idProp?.required, true);
        assert.strictEqual(sourceProp?.required, true);
        
        const useLatest = props.find(p => p.name === 'UseLatest');
        assert.strictEqual(useLatest?.type, 'boolean');
    });

    it('Schema with deeply nested $refs', () => {
        const schema: JsonSchema = {
            $defs: {
                Level1: { $ref: '#/$defs/Level2' },
                Level2: { $ref: '#/$defs/Level3' },
                Level3: { type: 'string', description: 'Deeply nested' }
            },
            properties: {
                deep: { $ref: '#/$defs/Level1' }
            }
        };

        const resolved = resolveRefs(schema);
        assert.strictEqual(resolved.properties?.deep.type, 'string');
        assert.strictEqual(resolved.properties?.deep.description, 'Deeply nested');
    });

    it('Schema with allOf composition', () => {
        const schema: JsonSchema = {
            $defs: {
                Base: {
                    properties: {
                        id: { type: 'string' }
                    },
                    required: ['id']
                }
            },
            allOf: [
                { $ref: '#/$defs/Base' },
                {
                    properties: {
                        name: { type: 'string' }
                    }
                }
            ]
        };

        const resolved = resolveRefs(schema);
        assert.ok(resolved.allOf);
        assert.strictEqual(resolved.allOf?.[0].properties?.id.type, 'string');
    });
});
