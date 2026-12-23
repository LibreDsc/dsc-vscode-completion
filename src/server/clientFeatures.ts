// Copyright (c) LibreDsc.
// Licensed under the MIT License.

import { ClientCapabilities, CompletionItemTag, InsertTextMode, MarkupKind } from 'vscode-languageserver';

/**
 * What the client said it can do when it started the server, as far as the server acts on it.
 * A client that said nothing gets the plainest form of everything: text without Markdown or
 * snippets, and no requests from the server that it might not answer.
 */
export interface ClientFeatures {
    /** Suggestions may be snippets, with tab stops and placeholders. */
    snippets: boolean;
    /** A suggestion may say how its lines are indented when it is inserted; these are the ways the client knows. */
    insertTextModes: readonly InsertTextMode[];
    /** What the client does with the indentation of a suggestion that doesn't say. Undefined when the client didn't tell. */
    defaultInsertTextMode: InsertTextMode | undefined;
    /** The documentation of a suggestion may be Markdown. */
    completionMarkdown: boolean;
    /** A deprecated suggestion is marked with a tag; without this, with the older `deprecated` flag. */
    completionTags: boolean;
    /** A hover may be Markdown. */
    hoverMarkdown: boolean;
    /** The documentation of a signature may be Markdown. */
    signatureMarkdown: boolean;
    /** A parameter of a signature may be pointed out by where it is in the label. */
    parameterOffsets: boolean;
    /** A quick fix may carry its edit; without this a client only takes commands. */
    codeActionLiterals: boolean;
    /** An edit may name the version of the document it is for. */
    versionedEdits: boolean;
    /** The client answers `workspace/configuration`. */
    configuration: boolean;
    /** The client can be asked to send `workspace/didChangeConfiguration`. */
    configurationRegistration: boolean;
    /** The client can be asked to watch files. */
    watchedFilesRegistration: boolean;
    /** The client can be asked to fetch the semantic tokens again. */
    semanticTokensRefresh: boolean;
    /** The client can be asked to fetch the code lenses again. */
    codeLensRefresh: boolean;
}

function takesMarkdown(formats: MarkupKind[] | undefined): boolean {
    return Array.isArray(formats) && formats.includes(MarkupKind.Markdown);
}

/** Reads the capabilities of the `initialize` request. */
export function clientFeatures(capabilities: ClientCapabilities | undefined): ClientFeatures {
    const textDocument = capabilities?.textDocument;
    const workspace = capabilities?.workspace;
    const completionItem = textDocument?.completion?.completionItem;
    const signature = textDocument?.signatureHelp?.signatureInformation;
    return {
        snippets: completionItem?.snippetSupport === true,
        insertTextModes: completionItem?.insertTextModeSupport?.valueSet ?? [],
        defaultInsertTextMode: textDocument?.completion?.insertTextMode ?? undefined,
        completionMarkdown: takesMarkdown(completionItem?.documentationFormat),
        completionTags: completionItem?.tagSupport?.valueSet?.includes(CompletionItemTag.Deprecated) === true,
        hoverMarkdown: takesMarkdown(textDocument?.hover?.contentFormat),
        signatureMarkdown: takesMarkdown(signature?.documentationFormat),
        parameterOffsets: signature?.parameterInformation?.labelOffsetSupport === true,
        codeActionLiterals: textDocument?.codeAction?.codeActionLiteralSupport !== undefined,
        versionedEdits: workspace?.workspaceEdit?.documentChanges === true,
        configuration: workspace?.configuration === true,
        configurationRegistration: workspace?.didChangeConfiguration?.dynamicRegistration === true,
        watchedFilesRegistration: workspace?.didChangeWatchedFiles?.dynamicRegistration === true,
        semanticTokensRefresh: workspace?.semanticTokens?.refreshSupport === true,
        codeLensRefresh: workspace?.codeLens?.refreshSupport === true,
    };
}
