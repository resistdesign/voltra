import { createSearchTrace } from "../../../Indexing/Trace";
import { tokenize } from "../../../Indexing/tokenize";
import type {
  TextIndexBackend,
  LossyPagingReader,
} from "../../../Indexing/Types";
import { FullTextMemoryBackend } from "../InMemoryDataItemDBDriver/Indexing/FullTextMemoryBackend";
import {
  indexDocument,
  removeDocument,
  searchExact,
  searchLossy,
  setIndexBackend,
} from "../../../Indexing/API";
import { handler, setHandlerDependencies } from "../../../Indexing/Handler";

const runIndexingHandlerScenario = async () => {
  const backend = new FullTextMemoryBackend();
  setIndexBackend(backend);
  setHandlerDependencies({ backend });

  const documents = [
    { id: 1, text: "hello world" },
    { id: 2, text: "hello there" },
    { id: 3, text: "worldly matters" },
  ];

  await Promise.all(
    documents.map((document) =>
      indexDocument({ document, primaryField: "id", indexField: "text" }),
    ),
  );

  const apiLossyFirst = await searchLossy({
    query: "hello",
    indexField: "text",
    limit: 1,
  });
  const apiLossySecond = await searchLossy({
    query: "hello",
    indexField: "text",
    limit: 1,
    cursor: apiLossyFirst.nextCursor,
  });
  const apiExact = await searchExact({
    query: '"hello world"',
    indexField: "text",
  });

  const handlerIndex = await handler({
    action: "indexDocument",
    document: { id: 4, text: "hello world again" },
  });

  const handlerExactResponse = await handler({
    action: "searchExact",
    query: '"hello world"',
    indexField: "text",
  });
  const handlerExact = JSON.parse(handlerExactResponse.body);

  const handlerRemove = await handler({
    action: "removeDocument",
    document: { id: 2, text: "hello there" },
  });

  const handlerLossyResponse = await handler({
    action: "searchLossy",
    query: "hello",
    indexField: "text",
  });
  const handlerLossy = JSON.parse(handlerLossyResponse.body);

  await removeDocument({
    document: { id: 3, text: "worldly matters" },
    primaryField: "id",
    indexField: "text",
  });

  const apiLossyAfterRemove = await searchLossy({
    query: "worldly",
    indexField: "text",
  });

  return {
    apiLossyFirst,
    apiLossySecond,
    apiExact,
    handlerIndex,
    handlerExact,
    handlerRemove,
    handlerLossy,
    apiLossyAfterRemove,
  };
};

export const runIndexingHandlerApiLossyFirstScenario = async () =>
  (await runIndexingHandlerScenario()).apiLossyFirst;

export const runIndexingHandlerApiLossySecondScenario = async () =>
  (await runIndexingHandlerScenario()).apiLossySecond;

export const runIndexingHandlerApiExactScenario = async () =>
  (await runIndexingHandlerScenario()).apiExact;

export const runIndexingHandlerHandlerIndexScenario = async () =>
  (await runIndexingHandlerScenario()).handlerIndex;

export const runIndexingHandlerHandlerExactScenario = async () =>
  (await runIndexingHandlerScenario()).handlerExact;

export const runIndexingHandlerHandlerRemoveScenario = async () =>
  (await runIndexingHandlerScenario()).handlerRemove;

export const runIndexingHandlerHandlerLossyScenario = async () =>
  (await runIndexingHandlerScenario()).handlerLossy;

export const runIndexingHandlerApiLossyAfterRemoveScenario = async () =>
  (await runIndexingHandlerScenario()).apiLossyAfterRemove;

/** Standalone text queries continue across empty pages and long phrases. */
export const runLargeTextTraversal = async () => {
  const query = "one two three four five six seven eight nine ten";
  const { tokens } = tokenize(query);
  const size = 1_100;
  const id = (value: number) => String(value).padStart(4, "0");
  const firstMatch = 300;
  const trace = createSearchTrace();
  const backend = {
    loadTokenStats: async () => undefined,
    hasDocToken: async () => true,
    queryLossyPostingsPage: async (_token, _field, options) => {
      const start = Number(options?.exclusiveStartDocId ?? -1) + 1;
      if (start === 0) return { docIds: [], lastEvaluatedDocId: id(0) };
      const end = Math.min(start + (options?.limit ?? 32), size);
      return {
        docIds: Array.from({ length: end - start }, (_, index) =>
          id(start + index),
        ),
        lastEvaluatedDocId: end < size ? id(end - 1) : undefined,
      };
    },
    loadExactPositions: async (token: string, _field: string, docId: string) =>
      Number(docId) >= firstMatch && Number(docId) <= firstMatch + 1
        ? [tokens.indexOf(token)]
        : [0],
  } satisfies Partial<TextIndexBackend & LossyPagingReader>;
  const options = {
    backend: backend as TextIndexBackend,
    query,
    indexField: "text",
    trace,
  };
  const first = await searchExact({ ...options, limit: 1 });
  const verified = trace.candidatesVerified;
  const next = await searchExact({
    ...options,
    limit: 1,
    cursor: first.nextCursor,
  });
  const lossy = await searchLossy({ ...options, limit: 1_025 });
  let nonAdvancing = false;
  try {
    await searchLossy({
      ...options,
      backend: {
        ...backend,
        queryLossyPostingsPage: async () => ({
          docIds: [],
          lastEvaluatedDocId: id(0),
        }),
      } as TextIndexBackend,
    });
  } catch (error: any) {
    nonAdvancing =
      error.message === "Text postings did not advance in document order.";
  }
  return {
    first: first.docIds,
    next: next.docIds,
    exactTerminal: !next.nextCursor,
    verifiedMany: verified > 200,
    lossySize: lossy.docIds.length,
    lossyNext: !!lossy.nextCursor,
    nonAdvancing,
  };
};
