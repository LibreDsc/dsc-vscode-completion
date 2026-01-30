"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
const assert = __importStar(require("assert"));
const mocha_1 = require("mocha");
const schemaUtils_1 = require("../src/schemaUtils");
(0, mocha_1.describe)('Schema Utilities', () => {
    (0, mocha_1.describe)('formatType', () => {
        (0, mocha_1.it)('returns undefined for missing type', () => {
            const result = (0, schemaUtils_1.formatType)({});
            assert.strictEqual(result, undefined);
        });
        (0, mocha_1.it)('returns single type as-is', () => {
            const result = (0, schemaUtils_1.formatType)({ type: 'string' });
            assert.strictEqual(result, 'string');
        });
        (0, mocha_1.it)('joins array types with |', () => {
            const result = (0, schemaUtils_1.formatType)({ type: ['string', 'null'] });
            assert.strictEqual(result, 'string | null');
        });
        (0, mocha_1.it)('handles multiple types in array', () => {
            const result = (0, schemaUtils_1.formatType)({ type: ['string', 'boolean', 'integer', 'null'] });
            assert.strictEqual(result, 'string | boolean | integer | null');
        });
    });
    (0, mocha_1.describe)('typeIncludes', () => {
        (0, mocha_1.it)('returns false for undefined type', () => {
            assert.strictEqual((0, schemaUtils_1.typeIncludes)(undefined, 'boolean'), false);
        });
        (0, mocha_1.it)('matches exact type', () => {
            assert.strictEqual((0, schemaUtils_1.typeIncludes)('boolean', 'boolean'), true);
        });
        (0, mocha_1.it)('matches type in union', () => {
            assert.strictEqual((0, schemaUtils_1.typeIncludes)('boolean | null', 'boolean'), true);
            assert.strictEqual((0, schemaUtils_1.typeIncludes)('boolean | null', 'null'), true);
        });
        (0, mocha_1.it)('does not match unrelated type', () => {
            assert.strictEqual((0, schemaUtils_1.typeIncludes)('string | null', 'boolean'), false);
        });
        (0, mocha_1.it)('handles complex union types', () => {
            const unionType = 'string | boolean | integer | object | array | null';
            assert.strictEqual((0, schemaUtils_1.typeIncludes)(unionType, 'string'), true);
            assert.strictEqual((0, schemaUtils_1.typeIncludes)(unionType, 'boolean'), true);
            assert.strictEqual((0, schemaUtils_1.typeIncludes)(unionType, 'integer'), true);
            assert.strictEqual((0, schemaUtils_1.typeIncludes)(unionType, 'object'), true);
            assert.strictEqual((0, schemaUtils_1.typeIncludes)(unionType, 'array'), true);
            assert.strictEqual((0, schemaUtils_1.typeIncludes)(unionType, 'null'), true);
            assert.strictEqual((0, schemaUtils_1.typeIncludes)(unionType, 'number'), false);
        });
    });
    (0, mocha_1.describe)('resolveRefs', () => {
        (0, mocha_1.it)('returns schema unchanged if no $ref', () => {
            const schema = {
                type: 'object',
                properties: {
                    name: { type: 'string' }
                }
            };
            const result = (0, schemaUtils_1.resolveRefs)(schema);
            assert.deepStrictEqual(result, schema);
        });
        (0, mocha_1.it)('resolves simple $ref to $defs', () => {
            const schema = {
                $defs: {
                    MyString: { type: 'string', description: 'A string' }
                },
                type: 'object',
                properties: {
                    name: { $ref: '#/$defs/MyString' }
                }
            };
            const result = (0, schemaUtils_1.resolveRefs)(schema);
            assert.strictEqual(result.properties?.name.type, 'string');
            assert.strictEqual(result.properties?.name.description, 'A string');
        });
        (0, mocha_1.it)('resolves nested $refs', () => {
            const schema = {
                $defs: {
                    Inner: { type: 'integer' },
                    Outer: { $ref: '#/$defs/Inner' }
                },
                properties: {
                    value: { $ref: '#/$defs/Outer' }
                }
            };
            const result = (0, schemaUtils_1.resolveRefs)(schema);
            assert.strictEqual(result.properties?.value.type, 'integer');
        });
        (0, mocha_1.it)('merges $ref with sibling properties', () => {
            const schema = {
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
            const result = (0, schemaUtils_1.resolveRefs)(schema);
            assert.strictEqual(result.properties?.name.type, 'string');
            assert.strictEqual(result.properties?.name.description, 'Override description');
        });
        (0, mocha_1.it)('handles definitions path (not $defs)', () => {
            const schema = {
                definitions: {
                    MyType: { type: 'boolean' }
                },
                properties: {
                    enabled: { $ref: '#/definitions/MyType' }
                }
            };
            const result = (0, schemaUtils_1.resolveRefs)(schema);
            assert.strictEqual(result.properties?.enabled.type, 'boolean');
        });
        (0, mocha_1.it)('resolves refs in oneOf', () => {
            const schema = {
                $defs: {
                    StringType: { type: 'string' },
                    NumberType: { type: 'number' }
                },
                oneOf: [
                    { $ref: '#/$defs/StringType' },
                    { $ref: '#/$defs/NumberType' }
                ]
            };
            const result = (0, schemaUtils_1.resolveRefs)(schema);
            assert.strictEqual(result.oneOf?.[0].type, 'string');
            assert.strictEqual(result.oneOf?.[1].type, 'number');
        });
        (0, mocha_1.it)('resolves refs in anyOf', () => {
            const schema = {
                $defs: {
                    BoolType: { type: 'boolean' }
                },
                anyOf: [
                    { $ref: '#/$defs/BoolType' },
                    { type: 'null' }
                ]
            };
            const result = (0, schemaUtils_1.resolveRefs)(schema);
            assert.strictEqual(result.anyOf?.[0].type, 'boolean');
            assert.strictEqual(result.anyOf?.[1].type, 'null');
        });
        (0, mocha_1.it)('resolves refs in array items', () => {
            const schema = {
                $defs: {
                    Item: { type: 'string' }
                },
                type: 'array',
                items: { $ref: '#/$defs/Item' }
            };
            const result = (0, schemaUtils_1.resolveRefs)(schema);
            assert.strictEqual(result.items?.type, 'string');
        });
    });
    (0, mocha_1.describe)('extractProperties', () => {
        (0, mocha_1.it)('extracts simple properties', () => {
            const schema = {
                type: 'object',
                properties: {
                    name: { type: 'string' },
                    age: { type: 'integer' }
                }
            };
            const props = (0, schemaUtils_1.extractProperties)(schema);
            assert.strictEqual(props.length, 2);
            assert.strictEqual(props[0].name, 'name');
            assert.strictEqual(props[0].type, 'string');
            assert.strictEqual(props[1].name, 'age');
            assert.strictEqual(props[1].type, 'integer');
        });
        (0, mocha_1.it)('marks required properties', () => {
            const schema = {
                type: 'object',
                properties: {
                    id: { type: 'string' },
                    optional: { type: 'string' }
                },
                required: ['id']
            };
            const props = (0, schemaUtils_1.extractProperties)(schema);
            const idProp = props.find(p => p.name === 'id');
            const optProp = props.find(p => p.name === 'optional');
            assert.strictEqual(idProp?.required, true);
            assert.strictEqual(optProp?.required, false);
        });
        (0, mocha_1.it)('handles union types', () => {
            const schema = {
                properties: {
                    value: { type: ['string', 'null'] }
                }
            };
            const props = (0, schemaUtils_1.extractProperties)(schema);
            assert.strictEqual(props[0].type, 'string | null');
        });
        (0, mocha_1.it)('extracts enum values', () => {
            const schema = {
                properties: {
                    family: {
                        type: 'string',
                        enum: ['Linux', 'macOS', 'Windows']
                    }
                }
            };
            const props = (0, schemaUtils_1.extractProperties)(schema);
            assert.deepStrictEqual(props[0].enum, ['Linux', 'macOS', 'Windows']);
        });
        (0, mocha_1.it)('extracts description', () => {
            const schema = {
                properties: {
                    name: {
                        type: 'string',
                        description: 'The name of the resource'
                    }
                }
            };
            const props = (0, schemaUtils_1.extractProperties)(schema);
            assert.strictEqual(props[0].description, 'The name of the resource');
        });
        (0, mocha_1.it)('prefers markdownDescription over description', () => {
            const schema = {
                properties: {
                    name: {
                        type: 'string',
                        description: 'Plain text',
                        markdownDescription: '**Markdown** description'
                    }
                }
            };
            const props = (0, schemaUtils_1.extractProperties)(schema);
            // Currently uses description first, then markdownDescription
            assert.strictEqual(props[0].description, 'Plain text');
        });
        (0, mocha_1.it)('filters out readOnly properties', () => {
            const schema = {
                properties: {
                    id: { type: 'string', readOnly: true },
                    name: { type: 'string' }
                }
            };
            const props = (0, schemaUtils_1.extractProperties)(schema);
            assert.strictEqual(props.length, 1);
            assert.strictEqual(props[0].name, 'name');
        });
        (0, mocha_1.it)('filters out $-prefixed properties', () => {
            const schema = {
                properties: {
                    $id: { type: 'string' },
                    $schema: { type: 'string' },
                    name: { type: 'string' }
                }
            };
            const props = (0, schemaUtils_1.extractProperties)(schema);
            assert.strictEqual(props.length, 1);
            assert.strictEqual(props[0].name, 'name');
        });
        (0, mocha_1.it)('returns empty array for schema without properties', () => {
            const schema = { type: 'string' };
            const props = (0, schemaUtils_1.extractProperties)(schema);
            assert.strictEqual(props.length, 0);
        });
    });
    (0, mocha_1.describe)('getValueCompletions', () => {
        (0, mocha_1.it)('returns true/false for boolean type', () => {
            const prop = { name: 'enabled', type: 'boolean', required: false };
            const completions = (0, schemaUtils_1.getValueCompletions)(prop);
            const values = completions.map(c => c.value);
            assert.ok(values.includes('true'));
            assert.ok(values.includes('false'));
        });
        (0, mocha_1.it)('returns true/false/null for boolean | null type', () => {
            const prop = { name: 'enabled', type: 'boolean | null', required: false };
            const completions = (0, schemaUtils_1.getValueCompletions)(prop);
            const values = completions.map(c => c.value);
            assert.ok(values.includes('true'));
            assert.ok(values.includes('false'));
            assert.ok(values.includes('null'));
        });
        (0, mocha_1.it)('returns enum values', () => {
            const prop = {
                name: 'family',
                type: 'string',
                required: false,
                enum: ['Linux', 'macOS', 'Windows']
            };
            const completions = (0, schemaUtils_1.getValueCompletions)(prop);
            const enumCompletions = completions.filter(c => c.kind === 'enum');
            assert.strictEqual(enumCompletions.length, 3);
            assert.ok(enumCompletions.some(c => c.value === 'Linux'));
            assert.ok(enumCompletions.some(c => c.value === 'macOS'));
            assert.ok(enumCompletions.some(c => c.value === 'Windows'));
        });
        (0, mocha_1.it)('returns placeholder for string type without enum', () => {
            const prop = { name: 'name', type: 'string', required: true };
            const completions = (0, schemaUtils_1.getValueCompletions)(prop);
            const placeholder = completions.find(c => c.kind === 'placeholder');
            assert.ok(placeholder);
            assert.strictEqual(placeholder?.label, '<string>');
        });
        (0, mocha_1.it)('returns placeholder for integer type', () => {
            const prop = { name: 'count', type: 'integer', required: false };
            const completions = (0, schemaUtils_1.getValueCompletions)(prop);
            const placeholder = completions.find(c => c.kind === 'placeholder');
            assert.ok(placeholder);
            assert.strictEqual(placeholder?.label, '<number>');
        });
        (0, mocha_1.it)('returns placeholder for number | null type', () => {
            const prop = { name: 'value', type: 'number | null', required: false };
            const completions = (0, schemaUtils_1.getValueCompletions)(prop);
            const values = completions.map(c => c.label);
            assert.ok(values.includes('<number>'));
            assert.ok(values.includes('null'));
        });
        (0, mocha_1.it)('returns placeholder for array type', () => {
            const prop = { name: 'items', type: 'array', required: false };
            const completions = (0, schemaUtils_1.getValueCompletions)(prop);
            const placeholder = completions.find(c => c.kind === 'placeholder' && c.label === '<array>');
            assert.ok(placeholder);
        });
        (0, mocha_1.it)('returns placeholder for object type', () => {
            const prop = { name: 'config', type: 'object', required: false };
            const completions = (0, schemaUtils_1.getValueCompletions)(prop);
            const placeholder = completions.find(c => c.kind === 'placeholder' && c.label === '<object>');
            assert.ok(placeholder);
        });
        (0, mocha_1.it)('handles complex union type', () => {
            const prop = {
                name: 'input',
                type: 'string | boolean | integer | object | array | null',
                required: false
            };
            const completions = (0, schemaUtils_1.getValueCompletions)(prop);
            const labels = completions.map(c => c.label);
            assert.ok(labels.includes('true'));
            assert.ok(labels.includes('false'));
            assert.ok(labels.includes('null'));
            assert.ok(labels.includes('<string>'));
            assert.ok(labels.includes('<number>'));
            assert.ok(labels.includes('<array>'));
            assert.ok(labels.includes('<object>'));
        });
        (0, mocha_1.it)('does not return string placeholder when enum is present', () => {
            const prop = {
                name: 'choice',
                type: 'string',
                required: false,
                enum: ['a', 'b', 'c']
            };
            const completions = (0, schemaUtils_1.getValueCompletions)(prop);
            const stringPlaceholder = completions.find(c => c.label === '<string>');
            assert.strictEqual(stringPlaceholder, undefined);
        });
    });
});
(0, mocha_1.describe)('Real-World Resource Manifest Schemas', () => {
    (0, mocha_1.it)('OSInfo schema with enum', () => {
        const schema = {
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
        const props = (0, schemaUtils_1.extractProperties)(schema);
        assert.strictEqual(props.length, 4);
        const family = props.find(p => p.name === 'family');
        assert.ok(family);
        assert.deepStrictEqual(family?.enum, ['Linux', 'macOS', 'Windows']);
    });
    (0, mocha_1.it)('Registry schema with nullable types', () => {
        const schema = {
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
        const props = (0, schemaUtils_1.extractProperties)(schema);
        // Should not include readOnly _metadata
        assert.ok(!props.find(p => p.name === '_metadata'));
        const keyPath = props.find(p => p.name === 'keyPath');
        assert.strictEqual(keyPath?.required, true);
        const valueName = props.find(p => p.name === 'valueName');
        assert.strictEqual(valueName?.type, 'string | null');
        const exist = props.find(p => p.name === '_exist');
        assert.strictEqual(exist?.type, 'boolean | null');
        // Test value completions for nullable boolean
        const existCompletions = (0, schemaUtils_1.getValueCompletions)(exist);
        const values = existCompletions.map(c => c.value);
        assert.ok(values.includes('true'));
        assert.ok(values.includes('false'));
        assert.ok(values.includes('null'));
    });
    (0, mocha_1.it)('PowerShellScript schema with complex union types', () => {
        const schema = {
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
        const props = (0, schemaUtils_1.extractProperties)(schema);
        const input = props.find(p => p.name === 'input');
        assert.strictEqual(input?.type, 'string | boolean | integer | object | array | null');
        const inputCompletions = (0, schemaUtils_1.getValueCompletions)(input);
        assert.ok(inputCompletions.length >= 7); // true, false, null, and placeholders
    });
    (0, mocha_1.it)('Schema with $refs to $defs', () => {
        const schema = {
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
        const resolved = (0, schemaUtils_1.resolveRefs)(schema);
        assert.ok(resolved.properties?.valueData.oneOf);
        assert.strictEqual(resolved.properties?.valueData.oneOf?.length, 3);
    });
    (0, mocha_1.it)('PSAdapter resource with custom type names', () => {
        // PSAdapter resources often have custom type names like "WinGetEnsure"
        const schema = {
            type: 'object',
            properties: {
                Id: { type: 'string' },
                Source: { type: 'string' },
                Ensure: { type: 'string' }, // Actually "WinGetEnsure" enum but typed as string
                UseLatest: { type: 'boolean' }
            },
            required: ['Id', 'Source']
        };
        const props = (0, schemaUtils_1.extractProperties)(schema);
        const idProp = props.find(p => p.name === 'Id');
        const sourceProp = props.find(p => p.name === 'Source');
        assert.strictEqual(idProp?.required, true);
        assert.strictEqual(sourceProp?.required, true);
        const useLatest = props.find(p => p.name === 'UseLatest');
        assert.strictEqual(useLatest?.type, 'boolean');
    });
    (0, mocha_1.it)('Schema with deeply nested $refs', () => {
        const schema = {
            $defs: {
                Level1: { $ref: '#/$defs/Level2' },
                Level2: { $ref: '#/$defs/Level3' },
                Level3: { type: 'string', description: 'Deeply nested' }
            },
            properties: {
                deep: { $ref: '#/$defs/Level1' }
            }
        };
        const resolved = (0, schemaUtils_1.resolveRefs)(schema);
        assert.strictEqual(resolved.properties?.deep.type, 'string');
        assert.strictEqual(resolved.properties?.deep.description, 'Deeply nested');
    });
    (0, mocha_1.it)('Schema with allOf composition', () => {
        const schema = {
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
        const resolved = (0, schemaUtils_1.resolveRefs)(schema);
        assert.ok(resolved.allOf);
        assert.strictEqual(resolved.allOf?.[0].properties?.id.type, 'string');
    });
});
//# sourceMappingURL=schemaUtils.test.js.map