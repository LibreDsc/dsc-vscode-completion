// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import * as assert from 'assert';
import { describe, it } from 'mocha';
import { collectIncludePaths, escapesBaseDir, getIncludeLinks } from '../src/language/includePaths';
import { parse } from '../src/language/yamlDoc';
import { SCHEMA_LINE, defaultResources, knowledge, resource } from './helpers';

const HEAD = `${SCHEMA_LINE}\nresources:\n`;

const includeKnowledge = knowledge({
    resources: [
        ...defaultResources,
        resource('Microsoft.DSC/Include', {
            schema: {
                type: 'object',
                required: ['configurationFile'],
                properties: {
                    configurationFile: { type: 'string' },
                    parametersFile: { type: 'string' },
                    parameters: { type: 'object' },
                },
            },
        }),
    ],
});

describe('Include paths', () => {
    describe('escapesBaseDir', () => {
        it('allows paths that remain inside the document folder', () => {
            assert.strictEqual(escapesBaseDir('base.dsc.yaml'), false);
            assert.strictEqual(escapesBaseDir('./sub/base.dsc.yaml'), false);
            assert.strictEqual(escapesBaseDir('sub/../base.dsc.yaml'), false);
            assert.strictEqual(escapesBaseDir('sub/a/../../base.dsc.yaml'), false);
            assert.strictEqual(escapesBaseDir('C:\\configs\\base.dsc.yaml'), false);
            assert.strictEqual(escapesBaseDir('/etc/dsc/base.dsc.yaml'), false);
        });

        it('detects relative paths that escape the document folder', () => {
            assert.strictEqual(escapesBaseDir('../base.dsc.yaml'), true);
            assert.strictEqual(escapesBaseDir('..\\base.dsc.yaml'), true);
            assert.strictEqual(escapesBaseDir('sub/../../base.dsc.yaml'), true);
            assert.strictEqual(escapesBaseDir('..'), true);
        });
    });

    describe('collectIncludePaths', () => {
        it('extracts configurationFile and parametersFile with inner ranges across YAML quoting styles', () => {
            const text = `${HEAD}  - name: Base
    type: Microsoft.DSC/Include
    properties:
      configurationFile: base.dsc.yaml
      parametersFile: 'params/base.dsc.parameters.yaml'
  - name: DoubleQuoted
    type: microsoft.dsc/include
    properties:
      configurationFile: "sub/other.dsc.yaml"
`;
            const entries = collectIncludePaths(parse(text), includeKnowledge);
            assert.deepStrictEqual(
                entries.map(e => ({
                    property: e.property,
                    rawPath: e.rawPath,
                    slice: text.slice(e.range.start, e.range.end),
                    escapesBaseDir: e.escapesBaseDir,
                })),
                [
                    {
                        property: 'configurationFile',
                        rawPath: 'base.dsc.yaml',
                        slice: 'base.dsc.yaml',
                        escapesBaseDir: false,
                    },
                    {
                        property: 'parametersFile',
                        rawPath: 'params/base.dsc.parameters.yaml',
                        slice: 'params/base.dsc.parameters.yaml',
                        escapesBaseDir: false,
                    },
                    {
                        property: 'configurationFile',
                        rawPath: 'sub/other.dsc.yaml',
                        slice: 'sub/other.dsc.yaml',
                        escapesBaseDir: false,
                    },
                ],
            );
        });

        it('extracts paths from JSON and JSONC documents without quotes', () => {
            const text = `{
  // include base document
  "$schema": "https://aka.ms/dsc/schemas/v3/bundled/config/document.json",
  "resources": [
    {
      "name": "Base",
      "type": "Microsoft.DSC/Include",
      "properties": {
        "configurationFile": "sub\\\\base.dsc.json",
        "parametersFile": "../outside.parameters.json"
      }
    }
  ]
}`;
            const entries = collectIncludePaths(parse(text, true), includeKnowledge);
            assert.deepStrictEqual(
                entries.map(e => ({
                    property: e.property,
                    rawPath: e.rawPath,
                    slice: text.slice(e.range.start, e.range.end),
                    escapesBaseDir: e.escapesBaseDir,
                })),
                [
                    {
                        property: 'configurationFile',
                        rawPath: 'sub\\base.dsc.json',
                        slice: 'sub\\\\base.dsc.json',
                        escapesBaseDir: false,
                    },
                    {
                        property: 'parametersFile',
                        rawPath: '../outside.parameters.json',
                        slice: '../outside.parameters.json',
                        escapesBaseDir: true,
                    },
                ],
            );
        });

        it('finds Include instances nested inside a group', () => {
            const text = `${HEAD}  - name: grp
    type: Microsoft.DSC/Group
    properties:
      resources:
        - name: nested
          type: Microsoft.DSC/Include
          properties:
            configurationFile: nested.dsc.yaml
`;
            const entries = collectIncludePaths(parse(text), includeKnowledge);
            assert.strictEqual(entries.length, 1);
            assert.strictEqual(entries[0].rawPath, 'nested.dsc.yaml');
        });

        it('skips expressions, empty values, and non-Include resources, but keeps escaped brackets', () => {
            const text = `${HEAD}  - name: Base
    type: Microsoft.DSC/Include
    properties:
      configurationFile: "[parameters('configFile')]"
      parametersFile: ""
  - name: LiteralBracket
    type: Microsoft.DSC/Include
    properties:
      configurationFile: "[[literal].dsc.yaml"
  - name: Other
    type: Microsoft.DSC.Debug/Echo
    properties:
      configurationFile: ignored.dsc.yaml
      output: hi
`;
            const entries = collectIncludePaths(parse(text), includeKnowledge);
            assert.strictEqual(entries.length, 1);
            assert.strictEqual(entries[0].rawPath, '[[literal].dsc.yaml');
        });
    });

    describe('getIncludeLinks', () => {
        it('returns links only for non-escaping paths whose target file exists', () => {
            const text = `${HEAD}  - name: One
    type: Microsoft.DSC/Include
    properties:
      configurationFile: existing.dsc.yaml
      parametersFile: missing.parameters.yaml
  - name: Two
    type: Microsoft.DSC/Include
    properties:
      configurationFile: sub/../existing.dsc.yaml
      parametersFile: ../existing.dsc.yaml
`;
            const links = getIncludeLinks(parse(text), includeKnowledge, {
                baseDir: '/workspace',
                fileExists: (_dir, rawPath) => rawPath === 'existing.dsc.yaml' || rawPath === 'sub/../existing.dsc.yaml',
            });
            assert.deepStrictEqual(
                links.map(link => ({
                    property: link.property,
                    rawPath: link.rawPath,
                    slice: text.slice(link.range.start, link.range.end),
                })),
                [
                    { property: 'configurationFile', rawPath: 'existing.dsc.yaml', slice: 'existing.dsc.yaml' },
                    { property: 'configurationFile', rawPath: 'sub/../existing.dsc.yaml', slice: 'sub/../existing.dsc.yaml' },
                ],
            );
        });

        it('returns no links when baseDir is unavailable', () => {
            const text = `${HEAD}  - name: One\n    type: Microsoft.DSC/Include\n    properties:\n      configurationFile: base.dsc.yaml\n`;
            const links = getIncludeLinks(parse(text), includeKnowledge, {
                fileExists: () => true,
            });
            assert.deepStrictEqual(links, []);
        });
    });
});
