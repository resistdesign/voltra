/**
 * @packageDocumentation
 *
 * Facade functions for indexing documents and running lossy/exact search with
 * cursor support. Configure a default backend via {@link setIndexBackend}, or
 * pass a backend per call.
 *
 * Example:
 * ```ts
 * import { indexDocument, searchExact } from "./Api";
 *
 * await indexDocument({ document: { id: "1", text: "hello world" }, primaryField: "id", indexField: "text", backend });
 * const results = await searchExact({ query: "\"hello world\"", indexField: "text", backend, limit: 10 });
 * ```
 */
import {
  decodeExactCursor,
  decodeLossyCursor,
  encodeExactCursor,
  encodeLossyCursor,
} from "./Cursor";
import { tokenize, tokenizeLossyTrigrams } from "./tokenize";
import type {
  DocId,
  DocTokenBatchReader,
  DocTokenReader,
  DocumentRecord,
  TextIndexBackend,
  IndexReader,
  LossyPagingReader,
} from "./Types";
import type { SearchTrace } from "./Trace";
import { createHash } from "./hashUniversal";
import { compareDocId, normalizeDocId } from "./docId";
import { fingerprintIndexQuery } from "./query/Cursor";

type TraceableIndexBackend = TextIndexBackend & {
  setActiveTrace(trace?: SearchTrace): void;
};

/**
 * Input for indexing a document.
 * */
export type IndexDocumentInput = {
  /**
   * Document record to index.
   */
  document: DocumentRecord;
  /**
   * Field name used as the document id.
   */
  primaryField: string;
  /**
   * Field name containing the text to index.
   */
  indexField: string;
  /**
   * Optional index field key to use for persistence when the index key should
   * be type-qualified. Defaults to indexField.
   */
  indexFieldQualified?: string;
  /**
   * Optional backend override (defaults to configured backend).
   */
  backend?: TextIndexBackend;
};

/**
 * Input for removing a document from the index.
 * */
export type RemoveDocumentInput = {
  /**
   * Document record to remove.
   */
  document: DocumentRecord;
  /**
   * Field name used as the document id.
   */
  primaryField: string;
  /**
   * Field name containing the text to remove from the index.
   */
  indexField: string;
  /**
   * Optional index field key to use for persistence when the index key should
   * be type-qualified. Defaults to indexField.
   */
  indexFieldQualified?: string;
  /**
   * Optional backend override (defaults to configured backend).
   */
  backend?: TextIndexBackend;
};

/**
 * Input for replacing a document in the index.
 * */
export type ReplaceDocumentInput = {
  /**
   * Previous document record to remove.
   */
  previousDocument: DocumentRecord;
  /**
   * Next document record to index.
   */
  nextDocument: DocumentRecord;
  /**
   * Field name used as the document id.
   */
  primaryField: string;
  /**
   * Field name containing the text to index.
   */
  indexField: string;
  /**
   * Optional index field key to use for persistence when the index key should
   * be type-qualified. Defaults to indexField.
   */
  indexFieldQualified?: string;
  /**
   * Optional backend override (defaults to configured backend).
   */
  backend?: TextIndexBackend;
};

/**
 * Input for lossy search with paging support.
 * */
export type SearchLossyInput = {
  /**
   * Search query string.
   */
  query: string;
  /**
   * Field name containing the indexed text.
   */
  indexField: string;
  /**
   * Optional maximum number of results to return.
   */
  limit?: number;
  /**
   * Optional cursor string for pagination.
   */
  cursor?: string;
  /**
   * Optional backend override (defaults to configured backend).
   */
  backend?: TextIndexBackend;
  /**
   * Optional trace instance for metrics collection.
   */
  trace?: SearchTrace;
};

/**
 * Input for exact search with verification/paging support.
 * */
export type SearchExactInput = {
  /**
   * Search query string.
   */
  query: string;
  /**
   * Field name containing the indexed text.
   */
  indexField: string;
  /**
   * Optional maximum number of results to return.
   */
  limit?: number;
  /**
   * Optional cursor string for pagination.
   */
  cursor?: string;
  /**
   * Optional backend override (defaults to configured backend).
   */
  backend?: TextIndexBackend;
  /**
   * Optional trace instance for metrics collection.
   */
  trace?: SearchTrace;
};

/**
 * Search results with normalized tokens and an optional cursor.
 * */
export type SearchResult = {
  /**
   * Normalized query string.
   */
  normalized: string;
  /**
   * Tokens derived from the normalized query.
   */
  tokens: string[];
  /**
   * Matching document ids.
   */
  docIds: DocId[];
  /**
   * Cursor string for the next page, if more results exist.
   */
  nextCursor?: string;
};

let configuredBackend: TextIndexBackend | undefined;

/**
 * Set the default backend used by search and mutation calls.
 * @param backend Backend to use for subsequent operations.
 * @returns Nothing.
 * */
export function setIndexBackend(
  /**
   * Backend to use for subsequent indexing and search operations.
   */
  backend: TextIndexBackend,
): void {
  configuredBackend = backend;
}

function resolveBackend(
  backend: TextIndexBackend | undefined,
): TextIndexBackend {
  if (backend) {
    return backend;
  }

  if (!configuredBackend) {
    throw new Error(
      "Index backend is not configured. Call setIndexBackend or pass backend.",
    );
  }

  return configuredBackend;
}

function setBackendTrace(
  backend: TextIndexBackend,
  trace: SearchTrace | undefined,
): void {
  if (typeof (backend as TraceableIndexBackend).setActiveTrace === "function") {
    (backend as TraceableIndexBackend).setActiveTrace(trace);
  }
}

async function hashString(value: string): Promise<string> {
  return createHash("sha256").update(value).digest("hex");
}

function intersectTwoSorted(left: DocId[], right: DocId[]): DocId[] {
  const results: DocId[] = [];
  let leftIndex = 0;
  let rightIndex = 0;

  while (leftIndex < left.length && rightIndex < right.length) {
    const leftValue = left[leftIndex];
    const rightValue = right[rightIndex];

    if (leftValue === rightValue) {
      results.push(leftValue);
      leftIndex += 1;
      rightIndex += 1;
    } else if (compareDocId(leftValue, rightValue) < 0) {
      leftIndex += 1;
    } else {
      rightIndex += 1;
    }
  }

  return results;
}

function intersectSorted(lists: DocId[][]): DocId[] {
  if (lists.length === 0) {
    return [];
  }

  return lists.reduce((acc, current) => intersectTwoSorted(acc, current));
}

function supportsDocTokens(
  reader: IndexReader,
): reader is IndexReader & DocTokenReader {
  return (
    "hasDocToken" in reader &&
    typeof (reader as DocTokenReader).hasDocToken === "function"
  );
}

function supportsLossyPaging(
  reader: IndexReader,
): reader is IndexReader & LossyPagingReader {
  return (
    "queryLossyPostingsPage" in reader &&
    typeof reader.queryLossyPostingsPage === "function"
  );
}

function supportsBatchDocTokens(
  reader: IndexReader,
): reader is IndexReader & DocTokenBatchReader {
  return (
    "batchHasDocTokens" in reader &&
    typeof (reader as DocTokenBatchReader).batchHasDocTokens === "function"
  );
}

function buildExactPositions(tokens: string[]): Map<string, number[]> {
  const positions = new Map<string, number[]>();

  tokens.forEach((token, index) => {
    const list = positions.get(token) ?? [];
    list.push(index);
    positions.set(token, list);
  });

  return positions;
}

const TEXT_BATCH_SIZE = 32;

// Iterate only the physical postings page. A public continuation uses the
// last emitted document, so unread matches are reconstructed on the next call.
async function* postingBatches(
  reader: IndexReader & LossyPagingReader,
  token: string,
  indexField: string,
  after: DocId | undefined,
  trace?: SearchTrace,
): AsyncGenerator<DocId[]> {
  let start = after;
  do {
    if (trace) trace.postingsPages++;
    const page = await reader.queryLossyPostingsPage(token, indexField, {
      limit: TEXT_BATCH_SIZE,
      exclusiveStartDocId: start,
    });
    if (page.docIds.length > TEXT_BATCH_SIZE)
      throw new Error("Text postings exceeded the requested batch.");
    let previous = start;
    for (const id of page.docIds) {
      normalizeDocId(id, "text posting");
      if (previous !== undefined && compareDocId(id, previous) <= 0)
        throw new Error("Text postings did not advance in document order.");
      previous = id;
    }
    const next = page.lastEvaluatedDocId;
    if (next !== undefined) {
      normalizeDocId(next, "text posting position");
      if (
        (start !== undefined && compareDocId(next, start) <= 0) ||
        (previous !== undefined && compareDocId(next, previous) < 0)
      )
        throw new Error("Text postings did not advance in document order.");
    }
    if (page.docIds.length) yield page.docIds;
    start = next;
  } while (start !== undefined);
}

async function selectPrimaryToken(
  reader: IndexReader,
  tokens: string[],
  indexField: string,
  trace?: SearchTrace,
): Promise<string> {
  let primary = tokens[0];
  let best: number | undefined;
  for (const token of tokens) {
    const stats = await reader.loadTokenStats(token, indexField);
    if (stats?.df !== undefined && (best === undefined || stats.df < best)) {
      best = stats.df;
      primary = token;
    }
  }
  if (trace) trace.primaryTokenHash = await hashString(primary);
  return primary;
}

// If a custom paged backend has no point membership, merge its sorted
// postings directly with one request-local page per token.
async function* intersectPostingStreams(
  reader: IndexReader & LossyPagingReader,
  tokens: string[],
  indexField: string,
  after?: DocId,
  trace?: SearchTrace,
): AsyncGenerator<DocId> {
  async function* stream(token: string): AsyncGenerator<DocId> {
    for await (const batch of postingBatches(
      reader,
      token,
      indexField,
      after,
      trace,
    ))
      yield* batch;
  }
  const streams = tokens.map(stream);
  try {
    const heads = [];
    for (const source of streams) heads.push(await source.next());
    while (!heads.some((head) => head.done)) {
      let largest = heads[0].value as DocId;
      for (const head of heads)
        if (compareDocId(head.value, largest) > 0) largest = head.value;
      if (heads.every((head) => compareDocId(head.value, largest) === 0)) {
        yield largest;
        for (const [index, source] of streams.entries())
          heads[index] = await source.next();
      } else {
        for (const [index, source] of streams.entries()) {
          while (
            !heads[index].done &&
            compareDocId(heads[index].value, largest) < 0
          )
            heads[index] = await source.next();
          if (heads[index].done) return;
        }
      }
    }
  } finally {
    for (const source of streams) await source.return(undefined);
  }
}

async function* legacyPostingBatches(
  reader: IndexReader,
  tokens: string[],
  indexField: string,
  after?: DocId,
): AsyncGenerator<DocId[]> {
  // Readers with only the bulk capability necessarily load a complete posting.
  // Intersect incrementally so even these readers do not retain all postings.
  let candidates = await reader.loadLossyPostings(tokens[0], indexField);
  for (let index = 1; index < tokens.length && candidates.length; index++)
    candidates = intersectSorted([
      candidates,
      await reader.loadLossyPostings(tokens[index], indexField),
    ]);
  for (let index = 0; index < candidates.length; index += TEXT_BATCH_SIZE) {
    const batch = candidates.slice(index, index + TEXT_BATCH_SIZE);
    yield after === undefined
      ? batch
      : batch.filter((id) => compareDocId(id, after) > 0);
  }
}

async function filterByTokens(
  reader: IndexReader,
  ids: DocId[],
  tokens: string[],
  indexField: string,
  trace?: SearchTrace,
): Promise<DocId[]> {
  if (!supportsDocTokens(reader)) return ids;
  let remaining = ids;
  for (const token of tokens) {
    if (!remaining.length) break;
    if (supportsBatchDocTokens(reader)) {
      const keys = remaining.map((docId) => ({ docId, indexField, token }));
      if (trace) {
        trace.batchGetCalls++;
        trace.batchGetKeys += keys.length;
      }
      const found = await reader.batchHasDocTokens(keys);
      if (found.length !== keys.length)
        throw new Error("Text membership batch returned misaligned results.");
      remaining = remaining.filter((_, index) => found[index]);
    } else {
      const found = await Promise.all(
        remaining.map((id) => reader.hasDocToken(id, indexField, token)),
      );
      remaining = remaining.filter((_, index) => found[index]);
    }
  }
  return remaining;
}

function resolveIndexText(
  document: DocumentRecord,
  indexField: string,
): string {
  const value = document[indexField];
  if (value === null || value === undefined) {
    return "";
  }

  return String(value);
}

/**
 * Index a document using exact and lossy backends.
 *
 * Accepts {@link IndexDocumentInput} with document data, field configuration,
 * and an optional backend override.
 * @returns Promise resolved once indexing is complete.
 * */
export async function indexDocument({
  document,
  primaryField,
  indexField,
  indexFieldQualified,
  backend,
}: IndexDocumentInput): Promise<void> {
  const writer = resolveBackend(backend);
  const docId = normalizeDocId(document[primaryField], primaryField);
  const text = resolveIndexText(document, indexField);
  const indexFieldKey = indexFieldQualified ?? indexField;

  if (writer.writeDocument) {
    await writer.writeDocument(
      document,
      primaryField,
      indexField,
      indexFieldKey,
    );
    return;
  }

  if (!text) {
    return;
  }

  const { tokens: exactTokens } = tokenize(text);
  const { tokens: lossyTokens } = tokenizeLossyTrigrams(text);

  const uniqueLossyTokens = Array.from(new Set(lossyTokens));
  const positions = buildExactPositions(exactTokens);

  await Promise.all(
    uniqueLossyTokens.map((token) =>
      writer.addLossyPosting(token, indexFieldKey, docId),
    ),
  );
  await Promise.all(
    Array.from(positions.entries()).map(([token, tokenPositions]) =>
      writer.addExactPositions(token, indexFieldKey, docId, tokenPositions),
    ),
  );
}

/**
 * Remove a document from exact and lossy backends.
 *
 * Accepts {@link RemoveDocumentInput} with document data, field configuration,
 * and an optional backend override.
 * @returns Promise resolved once removal is complete.
 * */
export async function removeDocument({
  document,
  primaryField,
  indexField,
  indexFieldQualified,
  backend,
}: RemoveDocumentInput): Promise<void> {
  const writer = resolveBackend(backend);
  const docId = normalizeDocId(document[primaryField], primaryField);
  const text = resolveIndexText(document, indexField);
  const indexFieldKey = indexFieldQualified ?? indexField;

  if (writer.writeDocument) {
    await writer.writeDocument(
      { ...document, [indexField]: "" },
      primaryField,
      indexField,
      indexFieldKey,
      document,
    );
    return;
  }

  if (!text) {
    return;
  }

  const { tokens: exactTokens } = tokenize(text);
  const { tokens: lossyTokens } = tokenizeLossyTrigrams(text);

  const uniqueLossyTokens = Array.from(new Set(lossyTokens));
  const uniqueExactTokens = Array.from(new Set(exactTokens));

  await Promise.all(
    uniqueLossyTokens.map((token) =>
      writer.removeLossyPosting(token, indexFieldKey, docId),
    ),
  );
  await Promise.all(
    uniqueExactTokens.map((token) =>
      writer.removeExactPositions(token, indexFieldKey, docId),
    ),
  );
}

/**
 * Replace a document in exact and lossy backends.
 *
 * Accepts {@link ReplaceDocumentInput} with previous/next documents, field
 * configuration, and an optional backend override.
 * @returns Promise resolved once replacement is complete.
 * @remarks Replacement is remove-then-add; a failure between steps can
 * temporarily hide the document until retried.
 * */
export async function replaceFullTextDocument({
  previousDocument,
  nextDocument,
  primaryField,
  indexField,
  indexFieldQualified,
  backend,
}: ReplaceDocumentInput): Promise<void> {
  const writer = resolveBackend(backend);
  if (writer.writeDocument) {
    await writer.writeDocument(
      nextDocument,
      primaryField,
      indexField,
      indexFieldQualified ?? indexField,
      previousDocument,
    );
    return;
  }
  await removeDocument({
    backend,
    document: previousDocument,
    primaryField,
    indexField,
    indexFieldQualified,
  });
  await indexDocument({
    backend,
    document: nextDocument,
    primaryField,
    indexField,
    indexFieldQualified,
  });
}

/** Stream the historical union of trigram and short-prefix intersections. */
export async function searchLossy({
  query,
  indexField,
  limit,
  cursor,
  backend,
  trace,
}: SearchLossyInput): Promise<SearchResult> {
  validateTextPageSize(limit);
  const reader = resolveBackend(backend);
  setBackendTrace(reader, trace);
  try {
    const { normalized, tokens } = tokenizeLossyTrigrams(query);
    const queryId = fingerprintIndexQuery([indexField, normalized]);
    const after = decodeLossyCursor(cursor, queryId)?.lastDocId;
    const distinct = [...new Set(tokens)];
    const grams = distinct.filter((token) => !token.endsWith("*"));
    const prefixes = distinct.filter((token) => token.endsWith("*"));
    if (trace) {
      trace.tokenCount = normalized ? normalized.split(/\s+/).length : 0;
      trace.queryHash = await hashString(normalized);
    }
    async function* intersect(group: string[]): AsyncGenerator<DocId> {
      if (!group.length) return;
      if (supportsLossyPaging(reader) && supportsDocTokens(reader)) {
        const primary = await selectPrimaryToken(
          reader,
          group,
          indexField,
          trace,
        );
        const secondary = group.filter((token) => token !== primary);
        for await (const batch of postingBatches(
          reader,
          primary,
          indexField,
          after,
          trace,
        )) {
          if (trace) trace.candidatesVerified += batch.length;
          yield* await filterByTokens(
            reader,
            batch,
            secondary,
            indexField,
            trace,
          );
        }
      } else if (supportsLossyPaging(reader)) {
        yield* intersectPostingStreams(reader, group, indexField, after, trace);
      } else {
        for await (const batch of legacyPostingBatches(
          reader,
          group,
          indexField,
          after,
        ))
          yield* batch;
      }
    }
    const left = intersect(grams);
    const right = intersect(prefixes);
    const docIds: DocId[] = [];
    try {
      let a = await left.next();
      let b = await right.next();
      let last: DocId | undefined;
      while (!a.done || !b.done) {
        const comparison = a.done
          ? 1
          : b.done
            ? -1
            : compareDocId(a.value, b.value);
        const id: DocId = comparison <= 0 ? a.value : b.value;
        if (last === undefined || compareDocId(last, id) < 0) {
          if (docIds.length === limit)
            return {
              normalized,
              tokens,
              docIds,
              nextCursor: encodeLossyCursor({
                lastDocId: last!,
                query: queryId,
              }),
            };
          docIds.push(id);
          last = id;
        }
        if (comparison <= 0) a = await left.next();
        if (comparison >= 0) b = await right.next();
      }
      return { normalized, tokens, docIds };
    } finally {
      await left.return(undefined);
      await right.return(undefined);
    }
  } finally {
    setBackendTrace(reader, undefined);
  }
}

const validateTextPageSize = (limit: number | undefined): void => {
  if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1))
    throw new Error("Requested page must be a positive safe integer.");
};

async function loadExactPositionBatch(
  reader: IndexReader,
  indexField: string,
  ids: DocId[],
  tokens: string[],
  trace?: SearchTrace,
): Promise<Map<DocId, Map<string, Set<number>>>> {
  const byDocument = new Map<DocId, Map<string, Set<number>>>();
  const load = reader.batchLoadExactPositions?.bind(reader);
  const keyCount = ids.length * tokens.length;
  const keyBatchSize = load ? 100 : TEXT_BATCH_SIZE;
  for (let start = 0; start < keyCount; start += keyBatchSize) {
    const keys = Array.from(
      { length: Math.min(keyBatchSize, keyCount - start) },
      (_, offset) => {
        const index = start + offset;
        return {
          docId: ids[Math.floor(index / tokens.length)],
          indexField,
          token: tokens[index % tokens.length],
        };
      },
    );
    if (load && trace) {
      trace.batchGetCalls++;
      trace.batchGetKeys += keys.length;
    }
    const positions = load
      ? await load(keys)
      : await Promise.all(
          keys.map(({ docId, token }) =>
            reader.loadExactPositions(token, indexField, docId),
          ),
        );
    if (positions.length !== keys.length)
      throw new Error("Text positions batch returned misaligned results.");
    for (const [index, offsets] of positions.entries()) {
      if (!offsets?.length) continue;
      const { docId, token } = keys[index];
      let document = byDocument.get(docId);
      if (!document) {
        document = new Map();
        byDocument.set(docId, document);
      }
      document.set(token, new Set(offsets));
    }
  }
  return byDocument;
}

function hasExactPhrase(
  positions: Map<string, Set<number>> | undefined,
  phrase: string[],
): boolean {
  if (!positions) return false;
  for (const start of positions.get(phrase[0]) ?? [])
    if (
      phrase.every((token, offset) => positions.get(token)?.has(start + offset))
    )
      return true;
  return false;
}

/** Verify complete phrases incrementally and resume from the last emitted document. */
export async function searchExact({
  query,
  indexField,
  limit,
  cursor,
  backend,
  trace,
}: SearchExactInput): Promise<SearchResult> {
  validateTextPageSize(limit);
  const reader = resolveBackend(backend);
  setBackendTrace(reader, trace);
  try {
    const { normalized, tokens } = tokenize(query);
    const grams = [...new Set(tokenizeLossyTrigrams(query).tokens)];
    const queryId = fingerprintIndexQuery([indexField, normalized, grams]);
    const after = decodeExactCursor(cursor, queryId)?.lastDocId;
    const docIds: DocId[] = [];
    if (!tokens.length || !grams.length) return { normalized, tokens, docIds };
    if (trace) {
      trace.tokenCount = grams.length;
      trace.queryHash = await hashString(normalized);
    }
    const distinct = [...new Set(tokens)];
    const batches = supportsLossyPaging(reader)
      ? postingBatches(
          reader,
          await selectPrimaryToken(reader, grams, indexField, trace),
          indexField,
          after,
          trace,
        )
      : legacyPostingBatches(reader, grams, indexField, after);
    for await (const batch of batches) {
      const eligible = await filterByTokens(
        reader,
        batch,
        distinct,
        indexField,
        trace,
      );
      const positions = await loadExactPositionBatch(
        reader,
        indexField,
        eligible,
        distinct,
        trace,
      );
      for (const id of eligible) {
        if (trace) trace.candidatesVerified++;
        if (!hasExactPhrase(positions.get(id), tokens)) continue;
        if (docIds.length === limit)
          return {
            normalized,
            tokens,
            docIds,
            nextCursor: encodeExactCursor({
              lastDocId: docIds[docIds.length - 1],
              query: queryId,
            }),
          };
        docIds.push(id);
      }
    }
    return { normalized, tokens, docIds };
  } finally {
    setBackendTrace(reader, undefined);
  }
}
