/**
 * Document identifier type used in indexes and cursors.
 */
export type DocId = string | number;

/**
 * Storage-neutral scope used to coordinate derived index mutations.
 *
 * Implementations may batch, coalesce, transact, or otherwise coordinate
 * writes according to the backing storage system. Generic ORM/indexing code
 * depends only on this scope contract.
 */
export type IndexMutationScope = {
  /** Execute one logical index mutation scope. */
  run<T>(operation: () => Promise<T>): Promise<T>;
};

/**
 * Generic document record stored in the index.
 */
export type DocumentRecord = Record<string, unknown>;

/**
 * Reader interface for lossy postings lists.
 */
export type LossyReader = {
  /**
   * Load lossy postings for a token.
   * @param token Token to load postings for.
   * @param indexField Field name the token was indexed under.
   * @returns Array of document ids containing the token.
   */
  loadLossyPostings(token: string, indexField: string): Promise<DocId[]>;
};

/**
 * Page of lossy postings for paging-capable backends.
 */
export type LossyPostingsPage = {
  /**
   * Document ids in strict typed document order, after the requested boundary.
   */
  docIds: DocId[];
  /**
   * Doc id used to resume paging, if more records remain. It advances even when
   * the page contains no document ids.
   */
  lastEvaluatedDocId?: DocId;
};

/**
 * Options for paging through lossy postings.
 */
export type LossyPostingsPageOptions = {
  /**
   * Exclusive starting doc id for paging.
   */
  exclusiveStartDocId?: DocId;
  /**
   * Maximum number of doc ids to return.
   */
  limit?: number;
};

/**
 * Reader interface that supports paging through lossy postings.
 */
export type LossyPagingReader = {
  /**
   * Query a page of lossy postings for a token.
   * @param token Token to query postings for.
   * @param indexField Field name the token was indexed under.
   * @param options Paging options for the query.
   * @returns Postings page for the token.
   */
  queryLossyPostingsPage(
    token: string,
    indexField: string,
    options?: LossyPostingsPageOptions,
  ): Promise<LossyPostingsPage>;
};

/**
 * Key used to address a token within a document and field.
 */
export type DocTokenKey = {
  /**
   * Document id containing the token.
   */
  docId: DocId;
  /**
   * Field name the token was indexed under.
   */
  indexField: string;
  /**
   * Token value.
   */
  token: string;
};

/**
 * Reader interface for checking token existence in documents.
 */
export type DocTokenReader = {
  /**
   * Check if a document has a specific token.
   * @param docId Document id to check.
   * @param indexField Field name the token was indexed under.
   * @param token Token value to check.
   * @returns True when the token exists for the document.
   */
  hasDocToken(
    docId: DocId,
    indexField: string,
    token: string,
  ): Promise<boolean>;
};

/**
 * Batch reader interface for checking token existence.
 */
export type DocTokenBatchReader = {
  /**
   * Batch check document token existence.
   * @param keys Token keys to check.
   * @returns Array of booleans aligned with the input keys.
   */
  batchHasDocTokens(keys: DocTokenKey[]): Promise<boolean[]>;
};

/**
 * Reader interface for exact token positions.
 */
export type ExactReader = {
  /**
   * Load exact positions for a token in a document.
   * @param token Token to load positions for.
   * @param indexField Field name the token was indexed under.
   * @param docId Document id containing the token.
   * @returns Positions array or undefined if not present.
   */
  loadExactPositions(
    token: string,
    indexField: string,
    docId: DocId,
  ): Promise<number[] | undefined>;
};

/**
 * Batch reader interface for exact token positions.
 */
export type ExactBatchReader = {
  /**
   * Batch load exact positions for token keys.
   * @param keys Token keys to load positions for.
   * @returns Positions arrays aligned with the input keys.
   */
  batchLoadExactPositions(
    keys: DocTokenKey[],
  ): Promise<(number[] | undefined)[]>;
};

/**
 * Token statistics stored with the index.
 */
export type TokenStats = {
  /**
   * Document frequency for the token.
   */
  df?: number;
  /**
   * Optional stats version for planner compatibility.
   */
  version?: number;
};

/**
 * Reader interface for token statistics.
 */
export type TokenStatsReader = {
  /**
   * Load token statistics for a token.
   * @param token Token to load stats for.
   * @param indexField Field name the token was indexed under.
   * @returns Token stats or undefined when missing.
   */
  loadTokenStats(
    token: string,
    indexField: string,
  ): Promise<TokenStats | undefined>;
};

/**
 * Combined reader interface for lossy, exact, and stats operations.
 */
export type IndexReader = LossyReader &
  ExactReader &
  TokenStatsReader &
  Partial<ExactBatchReader>;

/**
 * Writer interface for lossy postings.
 */
export type LossyWriter = {
  /**
   * Add a lossy posting for a token.
   * @param token Token to add.
   * @param indexField Field name the token was indexed under.
   * @param docId Document id to associate.
   * @returns Promise resolved when the posting is written.
   */
  addLossyPosting(
    token: string,
    indexField: string,
    docId: DocId,
  ): Promise<void>;
  /**
   * Remove a lossy posting for a token.
   * @param token Token to remove.
   * @param indexField Field name the token was indexed under.
   * @param docId Document id to disassociate.
   * @returns Promise resolved when the posting is removed.
   */
  removeLossyPosting(
    token: string,
    indexField: string,
    docId: DocId,
  ): Promise<void>;
};

/**
 * Writer interface for exact token positions.
 */
export type ExactWriter = {
  /**
   * Add exact token positions for a document.
   * @param token Token to add.
   * @param indexField Field name the token was indexed under.
   * @param docId Document id to associate.
   * @param positions Token positions within the document.
   * @returns Promise resolved when positions are written.
   */
  addExactPositions(
    token: string,
    indexField: string,
    docId: DocId,
    positions: number[],
  ): Promise<void>;
  /**
   * Remove exact token positions for a document.
   * @param token Token to remove.
   * @param indexField Field name the token was indexed under.
   * @param docId Document id to disassociate.
   * @returns Promise resolved when positions are removed.
   */
  removeExactPositions(
    token: string,
    indexField: string,
    docId: DocId,
  ): Promise<void>;
};

/** Optional document-level writer that can diff and batch a whole field. */
export type DocumentIndexWriter = {
  writeDocument(
    document: DocumentRecord,
    primaryField: string,
    indexField: string,
    indexFieldQualified?: string,
    previousDocument?: DocumentRecord,
  ): Promise<void>;
};

/**
 * Combined writer interface for lossy and exact indexing.
 */
export type IndexWriter = LossyWriter &
  ExactWriter &
  Partial<DocumentIndexWriter>;

/** One full-text document/field mirror exposed to bounded maintenance tooling. */
export type TextIndexDocumentSnapshot = {
  /** Indexed document identifier. */
  docId: DocId;
  /** Fully qualified persisted index field. */
  indexField: string;
};

/** Options for bounded full-text document mirror enumeration. */
export type TextIndexDocumentListOptions = {
  /** Maximum physical mirror records to evaluate in one page. */
  limit?: number;
  /** Opaque backend continuation token. */
  cursor?: string;
  /**
   * Optional normalized keyspace probe position in the range [0, 1).
   *
   * Backends may use this as a best-effort starting hint when no cursor is
   * supplied. Deterministic maintenance enumeration remains the coverage
   * guarantee.
   */
  probe?: number;
};

/** Bounded page of full-text document/field mirrors. */
export type TextIndexDocumentPage = {
  /** Full-text mirror records in this page. */
  documents: TextIndexDocumentSnapshot[];
  /** Opaque continuation token when more records remain. */
  cursor?: string;
};

/**
 * Optional document-level maintenance capability for text indexes.
 *
 * This surface intentionally operates on persisted qualified fields and ids so
 * repair tooling does not need a deleted canonical item snapshot.
 */
export type TextIndexMaintenance = {
  /**
   * Check the expected and mirror-attributable document postings. With repair
   * enabled, correct differing artifacts. Undefined means unsupported.
   */
  reconcileDocumentArtifacts?(
    docId: DocId,
    indexField: string,
    content: string,
    repair: boolean,
  ): Promise<boolean | undefined>;
  /** Enumerate a bounded page of indexed document/field mirrors. */
  listDocuments(
    options?: TextIndexDocumentListOptions,
  ): Promise<TextIndexDocumentPage>;
  /**
   * Read the normalized persisted document mirror for one document/field pair.
   *
   * Undefined means no current text-index mirror exists.
   */
  readDocumentIndex(
    docId: DocId,
    indexField: string,
  ): Promise<string | undefined>;
  /** Remove every text-index artifact for one document/field pair. */
  removeDocumentIndex(docId: DocId, indexField: string): Promise<void>;
};

/**
 * Physical text-index backend for lossy postings, exact positions, token
 * membership, statistics, and document mutation.
 *
 * Text indexing is one capability of the logical indexed-query backend; it is
 * not a competing top-level query system.
 */
export type TextIndexBackend = IndexReader &
  IndexWriter &
  Partial<TextIndexMaintenance>;
