// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import bundledConfigSchema from './data/configSchema.json';
import { DscKnowledge, JsonSchema, ResourceInfo, isAdapterKind } from './types';

/**
 * Knowledge about a fixed list of resources. The extension builds one from what the language
 * server tells it about the resources of a document, to read that document the way the server does.
 */
export function knowledgeOf(resources: ResourceInfo[]): DscKnowledge {
    const byType = new Map(resources.map(resource => [resource.type.toLowerCase(), resource]));
    return {
        getConfigSchema: () => bundledConfigSchema as unknown as JsonSchema,
        getResource: type => byType.get(type.toLowerCase()),
        getResources: () => [...byType.values()],
        getAdapters: () => [...byType.values()].filter(resource => isAdapterKind(resource.kind)),
        getFunctions: () => [],
        getDscVersion: () => undefined,
        isReady: () => true,
    };
}
