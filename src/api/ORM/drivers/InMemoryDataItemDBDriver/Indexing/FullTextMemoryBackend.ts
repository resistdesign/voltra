/**
 * @packageDocumentation
 *
 * In-memory fulltext backend that combines lossy and exact indexes plus
 * doc-token membership checks. Useful for tests and local development.
 */
import { OrderedKeyMap } from "../../common/OrderedKeyMap";
import { ExactIndex } from "./ExactIndex";
import { LossyIndex } from "./LossyIndex";
import { tokenize } from "../../../../Indexing/tokenize";
import {
  FullTextIndexWriter,
  type FullTextDocumentMutation,
  type FullTextDocumentState,
} from "../../../../Indexing/fulltext/FullTextIndexWriter";
import { encodeIndexScalarIdentity } from "../../../../Indexing/IndexTable";
import type {
  DocId,
  DocTokenBatchReader,
  DocTokenKey,
  IndexReader,
  IndexWriter,
  LossyPagingReader,
  LossyPostingsPage,
  LossyPostingsPageOptions,
  TextIndexDocumentListOptions,
  TextIndexDocumentPage,
  TokenStats,
} from "../../../../Indexing/Types";

/**
 * In-memory backend combining lossy and exact indexes.
 */
export class FullTextMemoryBackend
  implements IndexReader, IndexWriter, LossyPagingReader, DocTokenBatchReader
{
  private LossyIndex = new LossyIndex();
  private ExactIndex = new ExactIndex();
  private documentFields = new OrderedKeyMap<
    string,
    {
      docId: DocId;
      indexField: string;
      tokens: Set<string>;
      content?: string;
    }
  >();
  private readonly documentWriter: FullTextIndexWriter;

  constructor() {
    this.documentWriter = new FullTextIndexWriter({
      loadDocumentContent: (docId, indexField) =>
        this.readDocumentIndex(docId, indexField),
      loadDocumentArtifacts: async (
        docId,
        indexField,
        candidates,
      ): Promise<FullTextDocumentState> => {
        const lossyTokens = candidates.lossyTokens.filter((token) =>
          this.LossyIndex.hasPosting(token, indexField, docId),
        );
        const exactTokens = candidates.exactTokens.flatMap((token) => {
          const positions = this.ExactIndex.getPositions(
            token,
            indexField,
            docId,
          );
          return positions ? [{ token, positions: [...positions] }] : [];
        });
        return {
          lossyTokens,
          exactTokens,
          membershipTokens: Array.from(
            new Set([...candidates.lossyTokens, ...candidates.exactTokens]),
          ).filter((token) =>
            this.documentFields
              .get(this.documentFieldKey(docId, indexField))
              ?.tokens.has(token),
          ),
        };
      },
      applyDocumentMutation: (docId, indexField, mutation) =>
        this.applyDocumentMutation(docId, indexField, mutation),
    });
  }

  private documentFieldKey = (docId: DocId, indexField: string): string => {
    return JSON.stringify([encodeIndexScalarIdentity(docId), indexField]);
  };

  private setMembership = (
    docId: DocId,
    indexField: string,
    token: string,
    present: boolean,
  ): void => {
    const key = this.documentFieldKey(docId, indexField);
    const state = this.documentFields.get(key);
    if (present) {
      if (state) state.tokens.add(token);
      else
        this.documentFields.set(key, {
          docId,
          indexField,
          tokens: new Set([token]),
        });
    } else if (state) {
      state.tokens.delete(token);
      if (!state.tokens.size && !state.content) this.documentFields.delete(key);
    }
  };

  private syncMembership = (
    docId: DocId,
    indexField: string,
    token: string,
  ): void => {
    this.setMembership(
      docId,
      indexField,
      token,
      this.LossyIndex.hasPosting(token, indexField, docId) ||
        !!this.ExactIndex.getPositions(token, indexField, docId),
    );
  };

  private applyDocumentMutation = async (
    docId: DocId,
    indexField: string,
    mutation: FullTextDocumentMutation,
  ): Promise<void> => {
    const affected = new Set<string>();

    for (const token of mutation.removeLossyTokens) {
      this.LossyIndex.removePosting(token, indexField, docId);
      affected.add(token);
    }
    for (const token of mutation.addLossyTokens) {
      this.LossyIndex.addPosting(token, indexField, docId);
      affected.add(token);
    }
    for (const token of mutation.removeExactTokens) {
      this.ExactIndex.removePositions(token, indexField, docId);
      affected.add(token);
    }
    for (const { token, positions } of mutation.putExactTokens) {
      this.ExactIndex.addPositions(token, indexField, docId, positions);
      affected.add(token);
    }

    for (const token of mutation.removeMembershipTokens) {
      this.setMembership(docId, indexField, token, false);
    }
    for (const token of mutation.addMembershipTokens) {
      this.setMembership(docId, indexField, token, true);
    }

    // Preserve membership for tokens whose exact/lossy representation changed
    // without changing union membership.
    for (const token of affected) {
      if (
        !mutation.removeMembershipTokens.includes(token) &&
        !mutation.addMembershipTokens.includes(token)
      ) {
        this.syncMembership(docId, indexField, token);
      }
    }
    const key = this.documentFieldKey(docId, indexField);
    const state = this.documentFields.get(key) ?? {
      docId,
      indexField,
      tokens: new Set<string>(),
    };
    state.content = mutation.normalizedContent;
    if (state.content || state.tokens.size) this.documentFields.set(key, state);
    else this.documentFields.delete(key);
  };

  /** Apply generic full-text document semantics to in-memory persistence. */
  reconcileDocumentArtifacts = (
    docId: DocId,
    indexField: string,
    content: string,
    repair: boolean,
  ) =>
    this.documentWriter.reconcileDocumentArtifacts(
      docId,
      indexField,
      content,
      repair,
    );

  async writeDocument(
    document: Record<string, unknown>,
    primaryField: string,
    indexField: string,
    indexFieldQualified = indexField,
    previousDocument?: Record<string, unknown>,
  ): Promise<void> {
    await this.documentWriter.writeDocument(
      document,
      primaryField,
      indexField,
      indexFieldQualified,
      previousDocument,
    );
  }

  /**
   * Add a lossy posting for a token.
   * @param token Token value to add.
   * @param indexField Field name the token was indexed under.
   * @param docId Document id containing the token.
   * @returns Promise resolved once posting is added.
   */
  async addLossyPosting(
    token: string,
    indexField: string,
    docId: DocId,
  ): Promise<void> {
    this.LossyIndex.addPosting(token, indexField, docId);
    this.syncMembership(docId, indexField, token);
  }

  /**
   * Remove a lossy posting for a token.
   * @param token Token value to remove.
   * @param indexField Field name the token was indexed under.
   * @param docId Document id containing the token.
   * @returns Promise resolved once posting is removed.
   */
  async removeLossyPosting(
    token: string,
    indexField: string,
    docId: DocId,
  ): Promise<void> {
    this.LossyIndex.removePosting(token, indexField, docId);
    this.syncMembership(docId, indexField, token);
  }

  /**
   * Load lossy postings for a token.
   * @param token Token value to load postings for.
   * @param indexField Field name the token was indexed under.
   * @returns Document ids containing the token.
   */
  async loadLossyPostings(token: string, indexField: string): Promise<DocId[]> {
    return this.LossyIndex.getPostings(token, indexField).docIds;
  }

  /**
   * Query a page of lossy postings for a token.
   * @param token Token value to query postings for.
   * @param indexField Field name the token was indexed under.
   * @param options Paging options for the query.
   * @returns Postings page with optional cursor.
   */
  async queryLossyPostingsPage(
    token: string,
    indexField: string,
    options: LossyPostingsPageOptions = {},
  ): Promise<LossyPostingsPage> {
    const { docIds, nextCursor } = this.LossyIndex.getPostings(
      token,
      indexField,
      {
        limit: options.limit,
        lastDocId: options.exclusiveStartDocId,
      },
    );

    return { docIds, lastEvaluatedDocId: nextCursor };
  }

  /**
   * Add exact token positions for a document.
   * @param token Token value to store positions for.
   * @param indexField Field name the token was indexed under.
   * @param docId Document id containing the token.
   * @param positions Token positions within the document.
   * @returns Promise resolved once positions are stored.
   */
  async addExactPositions(
    token: string,
    indexField: string,
    docId: DocId,
    positions: number[],
  ): Promise<void> {
    this.ExactIndex.addPositions(token, indexField, docId, positions);
    this.syncMembership(docId, indexField, token);
  }

  /**
   * Remove exact token positions for a document.
   * @param token Token value to remove positions for.
   * @param indexField Field name the token was indexed under.
   * @param docId Document id containing the token.
   * @returns Promise resolved once positions are removed.
   */
  async removeExactPositions(
    token: string,
    indexField: string,
    docId: DocId,
  ): Promise<void> {
    this.ExactIndex.removePositions(token, indexField, docId);
    this.syncMembership(docId, indexField, token);
  }

  /**
   * Load exact positions for a token in a document.
   * @param token Token value to load positions for.
   * @param indexField Field name the token was indexed under.
   * @param docId Document id containing the token.
   * @returns Positions array or undefined when missing.
   */
  async loadExactPositions(
    token: string,
    indexField: string,
    docId: DocId,
  ): Promise<number[] | undefined> {
    const positions = this.ExactIndex.getPositions(token, indexField, docId);
    return positions ? [...positions] : undefined;
  }

  /**
   * Batch load exact positions for token keys.
   * @param keys Token keys to load positions for.
   * @returns Positions arrays aligned with the input keys.
   */
  batchLoadExactPositions = async (
    keys: DocTokenKey[],
  ): Promise<(number[] | undefined)[]> => {
    return Promise.all(
      keys.map(({ docId, indexField, token }) =>
        this.loadExactPositions(token, indexField, docId),
      ),
    );
  };

  /**
   * Load token stats for a token.
   * @param token Token value to load stats for.
   * @param indexField Field name the token was indexed under.
   * @returns Token stats or undefined when no postings exist.
   */
  async loadTokenStats(
    token: string,
    indexField: string,
  ): Promise<TokenStats | undefined> {
    const postings = this.LossyIndex.getPostings(token, indexField);
    return postings.docIds.length > 0
      ? { df: postings.docIds.length, version: 1 }
      : undefined;
  }

  /**
   * Check whether a document contains a token.
   * @param docId Document id to check.
   * @param indexField Field name the token was indexed under.
   * @param token Token value to check.
   * @returns True when the document contains the token.
   */
  hasDocToken = async (
    docId: DocId,
    indexField: string,
    token: string,
  ): Promise<boolean> => {
    return (
      this.documentFields
        .get(this.documentFieldKey(docId, indexField))
        ?.tokens.has(token) ?? false
    );
  };

  /**
   * Batch check whether documents contain tokens.
   * @param keys Token keys to check.
   * @returns Booleans aligned with the input keys.
   */
  batchHasDocTokens = async (keys: DocTokenKey[]): Promise<boolean[]> => {
    return Promise.all(
      keys.map(({ docId, indexField, token }) =>
        this.hasDocToken(docId, indexField, token),
      ),
    );
  };

  /**
   * Enumerate indexed document/field pairs for bounded maintenance.
   * @param options Paging options.
   * @returns A deterministic page of text-index document mirrors.
   */
  listDocuments = async (
    options: TextIndexDocumentListOptions = {},
  ): Promise<TextIndexDocumentPage> => {
    const page = this.documentFields.page({
      limit: Math.max(1, options.limit ?? 100),
      after: options.cursor,
    });
    const last = page.values.at(-1);
    return {
      documents: page.values.map(({ docId, indexField }) => ({
        docId,
        indexField,
      })),
      cursor:
        last && page.hasMore
          ? this.documentFieldKey(last.docId, last.indexField)
          : undefined,
    };
  };

  /**
   * Read normalized indexed content reconstructed from exact token positions.
   * @param docId Document id to inspect.
   * @param indexField Fully qualified persisted index field.
   * @returns Normalized indexed content, or undefined when missing.
   */
  readDocumentIndex = async (
    docId: DocId,
    indexField: string,
  ): Promise<string | undefined> => {
    const state = this.documentFields.get(
      this.documentFieldKey(docId, indexField),
    );
    if (state?.content !== undefined) return state.content;
    const tokens = state?.tokens ?? [];
    const byPosition = new Map<number, string>();
    for (const token of tokens) {
      const positions = this.ExactIndex.getPositions(token, indexField, docId);
      if (!positions) {
        continue;
      }
      for (const position of positions) {
        byPosition.set(position, token);
      }
    }

    if (byPosition.size === 0) {
      return undefined;
    }

    const normalized = Array.from(byPosition.entries())
      .sort(([left], [right]) => left - right)
      .map(([, token]) => token)
      .join(" ");

    return tokenize(normalized).normalized || undefined;
  };

  /**
   * Remove every in-memory text-index artifact for one document/field pair.
   * @param docId Document id to clean.
   * @param indexField Fully qualified persisted index field.
   * @returns Promise resolved when cleanup is complete.
   */
  removeDocumentIndex = async (
    docId: DocId,
    indexField: string,
  ): Promise<void> => {
    const key = this.documentFieldKey(docId, indexField);
    const state = this.documentFields.get(key);
    for (const token of state?.tokens ?? []) {
      this.LossyIndex.removePosting(token, indexField, docId);
      this.ExactIndex.removePositions(token, indexField, docId);
    }
    this.documentFields.delete(key);
  };
}
