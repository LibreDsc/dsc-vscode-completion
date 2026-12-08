// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import * as vscode from 'vscode';
import { getSettings, isJsonDocument } from '../config';
import { DscLocator } from '../discovery/dscLocator';
import { DscMcpBridge } from '../discovery/mcpBridge';
import { ResourceRegistry } from '../discovery/resourceRegistry';
import { collectDocumentExpressions } from '../language/expressions';
import {
    SEMANTIC_TOKEN_MODIFIERS,
    SEMANTIC_TOKEN_TYPES,
    SemanticTokenModifier,
    SemanticTokenType,
    getSemanticTokens,
} from '../language/semanticTokens';
import { parse } from '../language/yamlDoc';
import { ExpressionParseResult, Log } from '../types';

const TYPE_INDEX = new Map<SemanticTokenType, number>(SEMANTIC_TOKEN_TYPES.map((type, index) => [type, index]));
const MODIFIER_MASK = new Map<SemanticTokenModifier, number>(
    SEMANTIC_TOKEN_MODIFIERS.map((modifier, index) => [modifier, 1 << index]),
);

/** Provides semantic syntax highlighting inside DSC configuration expressions. */
export class DscSemanticTokensProvider implements vscode.DocumentSemanticTokensProvider, vscode.Disposable {
    static readonly legend = new vscode.SemanticTokensLegend(
        [...SEMANTIC_TOKEN_TYPES],
        [...SEMANTIC_TOKEN_MODIFIERS],
    );

    private readonly changed = new vscode.EventEmitter<void>();
    readonly onDidChangeSemanticTokens = this.changed.event;
    private readonly disposables: vscode.Disposable[];

    constructor(
        private readonly log: Log,
        private readonly registry: ResourceRegistry,
        private readonly locator: DscLocator,
        private readonly bridge: DscMcpBridge,
        private readonly ensureStarted: () => void,
    ) {
        this.disposables = [
            this.changed,
            this.registry.onDidChange(() => this.changed.fire()),
            this.bridge.onDidConnect(() => {
                const dscPath = this.locator.find();
                if (getSettings().parseExpressions && (!dscPath || !this.bridge.isParseExpressionUnsupported(dscPath))) {
                    this.changed.fire();
                }
            }),
            vscode.workspace.onDidChangeConfiguration(event => {
                if (event.affectsConfiguration('dsc.semanticHighlighting') || event.affectsConfiguration('dsc.server.parseExpressions')) {
                    this.changed.fire();
                }
            }),
        ];
    }

    dispose(): void {
        this.disposables.forEach(disposable => disposable.dispose());
    }

    async provideDocumentSemanticTokens(
        document: vscode.TextDocument,
        token: vscode.CancellationToken,
    ): Promise<vscode.SemanticTokens | undefined> {
        const builder = new vscode.SemanticTokensBuilder(DscSemanticTokensProvider.legend);
        const settings = getSettings();
        if (!settings.semanticHighlighting) {
            return builder.build();
        }
        this.ensureStarted();
        if (token.isCancellationRequested) {
            return undefined;
        }

        try {
            const parsed = parse(document.getText(), isJsonDocument(document));
            let parsedExpressions: ReadonlyMap<string, ExpressionParseResult> | undefined;
            const dscPath = settings.parseExpressions ? this.locator.find() : undefined;
            if (dscPath) {
                const expressions = collectDocumentExpressions(parsed);
                if (expressions.length > 0) {
                    const controller = new AbortController();
                    const sub = token.onCancellationRequested(() => controller.abort());
                    try {
                        parsedExpressions = await this.bridge.parseExpressions(dscPath, expressions, {
                            includeTokens: true,
                            includeAst: false,
                            signal: controller.signal,
                        });
                    } finally {
                        sub.dispose();
                    }
                    if (token.isCancellationRequested) {
                        return undefined;
                    }
                }
            }

            const specs = getSemanticTokens(parsed, this.registry, parsedExpressions);
            for (const spec of specs) {
                const typeIndex = TYPE_INDEX.get(spec.type);
                if (typeIndex === undefined) {
                    continue;
                }
                let modifierMask = 0;
                for (const modifier of spec.modifiers) {
                    modifierMask |= MODIFIER_MASK.get(modifier) ?? 0;
                }
                builder.push(spec.line, spec.startChar, spec.length, typeIndex, modifierMask);
            }
            return builder.build();
        } catch (error) {
            this.log.error(`Semantic tokenization of ${document.fileName} failed`, error);
            return undefined;
        }
    }
}
