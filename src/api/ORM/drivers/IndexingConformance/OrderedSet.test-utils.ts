import type { TypeInfoMap } from "../../../../common/TypeParsing/TypeInfo";
import {
  createQueryCursorCodec,
  searchIndex,
  type IndexBackend,
  type IndexExpression,
  type IndexOrderBy,
  type IndexSearchOptions,
  type IndexCandidatePage,
  type CandidateSource,
} from "../../../Indexing/query";
import { indexDocument } from "../../../Indexing/API";
import { StructuredInMemoryBackend } from "../InMemoryDataItemDBDriver/Indexing/StructuredInMemoryBackend";
import { FullTextMemoryBackend } from "../InMemoryDataItemDBDriver/Indexing/FullTextMemoryBackend";
import { StructuredDdbBackend } from "../DynamoDBDataItemDBDriver/Indexing/StructuredDdbBackend";
import { InMemoryDynamoQueryClient } from "../DynamoDBDataItemDBDriver/Indexing/InMemoryDynamoQueryClient.test-utils";
import { StructuredS3Backend } from "../S3FileItemDBDriver/Indexing/StructuredS3Backend";
import { InMemoryS3IndexObjectStore } from "../S3FileItemDBDriver/Indexing/S3IndexObjectStore.test-utils";
import type { StructuredWriter } from "../../../Indexing/structured/Handlers";
import type { DocId } from "../../../Indexing/Types";

const secret = "voltra-ordered-set-native-test-secret-000000000000";
const cursorCodec = createQueryCursorCodec(secret);
const eq = (field: string, value: string | number): IndexExpression => ({
  type: "term",
  field,
  mode: "eq",
  value,
});
const range: IndexExpression = { type: "gte", field: "score", value: 0 };
const errorCode = async (fn: () => unknown): Promise<string> => {
  try {
    await fn();
    return "none";
  } catch (error: any) {
    return error.code ?? error.message;
  }
};
const id = (index: number) => `id${String(index).padStart(4, "0")}`;

const fixture = async (count = 1000) => {
  const values = new StructuredInMemoryBackend();
  for (let index = 0; index < count; index++)
    await values.write(id(index), {
      score: Math.floor(index / 3),
      owner: [17, 371, 891].includes(index) ? "target" : "other",
      group: index % 2 ? "odd" : "even",
      tags: index % 3 ? ["a", "b"] : ["b"],
    });
  return {
    values,
    backend: { values, valueWriter: values } satisfies IndexBackend,
  };
};
let large: ReturnType<typeof fixture> | undefined;
const largeFixture = () => (large ??= fixture());

const collect = async (
  backend: IndexBackend,
  expression: IndexExpression,
  options: IndexSearchOptions,
) => {
  const ids: DocId[] = [];
  const pages: IndexCandidatePage[] = [];
  let cursor: string | undefined;
  do {
    const page = await searchIndex(backend, expression, {
      ...options,
      cursor,
      cursorCodec: createQueryCursorCodec(secret),
    });
    ids.push(...page.candidateIds);
    pages.push(page);
    cursor = page.cursor;
    if (pages.length > 2000) throw new Error("Pagination failed to terminate.");
  } while (cursor);
  return { ids, pages };
};

export const runSparseOrderedPlan = async () => {
  const { backend } = await largeFixture();
  let terms = 0,
    ranges = 0,
    batches = 0;
  const wrapped: IndexBackend = {
    values: {
      ...backend.values,
      terms: {
        query: async (...args) => {
          terms++;
          return backend.values.terms.query(...args);
        },
      },
      ranges: {
        ...backend.values.ranges,
        all: async (...args) => {
          ranges++;
          return backend.values.ranges.all(...args);
        },
        gte: async (...args) => {
          ranges++;
          return backend.values.ranges.gte(...args);
        },
      },
      documents: {
        ...backend.values.documents!,
        getMany: async (...args) => {
          batches++;
          return backend.values.documents!.getMany!(...args);
        },
      },
    },
  };
  const result = await collect(
    wrapped,
    { and: [range, eq("owner", "target")] },
    {
      limit: 1,
      orderBy: [{ field: "score", reverse: true }],
      limits: { maxSortCandidates: 16, sourcePageSize: 8 },
    },
  );
  return {
    ids: result.ids,
    terms,
    ranges,
    batches,
    allExact: result.pages.every(
      (page) => page.diagnostics.executionStrategy === "boundedExact",
    ),
    bounded: result.pages.every(
      (page) =>
        page.diagnostics.candidatesExamined <= 16 &&
        page.diagnostics.bufferedCandidates <= 16,
    ),
  };
};

export const runDenseOrderedResume = async () => {
  const { backend } = await largeFixture();
  const result = await collect(backend, range, {
    limit: 17,
    orderBy: [{ field: "score" }],
    limits: {
      maxSortCandidates: 8,
      sourcePageSize: 16,
      maxCandidates: 96,
      maxBackendPages: 20,
    },
  });
  return {
    total: result.ids.length,
    unique: new Set(result.ids).size,
    correct: result.ids.every((value, index) => value === id(index)),
    native: result.pages.every(
      (page) => page.diagnostics.executionStrategy === "orderedIndexFirst",
    ),
    bounded: result.pages.every(
      (page) =>
        page.diagnostics.candidatesExamined <= 32 &&
        page.diagnostics.bufferedCandidates <= 16,
    ),
    terminal: !result.pages.at(-1)!.cursor,
  };
};

export const runDenseBooleanUnion = async () => {
  const { backend } = await largeFixture();
  const expression: IndexExpression = {
    or: [
      { type: "term", field: "tags", mode: "contains", value: "a" },
      { type: "term", field: "tags", mode: "contains", value: "b" },
    ],
  };
  const result = await collect(backend, expression, {
    limit: 23,
    limits: { sourcePageSize: 16, maxSortCandidates: 8, maxBackendPages: 160 },
  });
  return {
    total: result.ids.length,
    unique: new Set(result.ids).size,
    correct: result.ids.every((value, index) => value === id(index)),
    streamed: result.pages.every(
      (page) => page.diagnostics.executionStrategy === "membershipFirst",
    ),
    bounded: result.pages.every(
      (page) => page.diagnostics.bufferedCandidates <= 16,
    ),
  };
};

export const runCompoundAndTypedOrdering = async () => {
  const values = new StructuredInMemoryBackend();
  for (const [rowId, score, name] of [
    [1, 2, "b"],
    ["1", 2, "b"],
    ["z", 2, "a"],
    ["low", -1, "z"],
    ["null", null, "x"],
    ["missing", undefined, "x"],
  ] as const) {
    await values.write(rowId, {
      ...(score === undefined ? {} : { score }),
      name,
      group: "selected",
    });
  }
  const backend = { values };
  const tuple: IndexOrderBy[] = [
    { field: "score", reverse: true },
    { field: "name" },
  ];
  const result = await collect(backend, eq("group", "selected"), {
    limit: 1,
    orderBy: tuple,
    limits: { maxSortCandidates: 8, sourcePageSize: 2 },
  });
  const typed = await collect(backend, eq("name", "b"), {
    limit: 1,
    orderBy: [{ field: "score" }],
    limits: { maxSortCandidates: 8, sourcePageSize: 2 },
  });
  return {
    compound: result.ids,
    typed: typed.ids,
    terminal: !result.pages.at(-1)!.cursor,
  };
};

export const runCursorProtection = async () => {
  const { backend } = await largeFixture();
  const options: IndexSearchOptions = {
    limit: 2,
    cursorCodec,
    orderBy: [{ field: "score" }],
    planFingerprintParts: { role: "reader" },
    limits: { sourcePageSize: 4, maxSortCandidates: 4 },
  };
  const first = await searchIndex(backend, range, options);
  const token = first.cursor!;
  const next = await searchIndex(backend, range, {
    ...options,
    cursor: token,
    cursorCodec: createQueryCursorCodec(secret),
  });
  const bytes = atob(token.replace(/-/g, "+").replace(/_/g, "/"));
  const payload = JSON.parse(await cursorCodec.open(token));
  return {
    next: next.candidateIds,
    opaque:
      !bytes.includes("id000") &&
      !bytes.includes("score") &&
      !bytes.includes("reader"),
    noOffset: !("offset" in payload),
    bounded: token.length < 16384,
    tamper: await errorCode(() =>
      searchIndex(backend, range, {
        ...options,
        cursor:
          token.slice(0, 20) +
          (token[20] === "A" ? "B" : "A") +
          token.slice(21),
      }),
    ),
    wrongKey: await errorCode(() =>
      searchIndex(backend, range, {
        ...options,
        cursor: token,
        cursorCodec: createQueryCursorCodec(secret + "different"),
      }),
    ),
    wrongScope: await errorCode(() =>
      searchIndex(backend, range, {
        ...options,
        cursor: token,
        planFingerprintParts: { role: "other" },
      }),
    ),
    wrongType: await errorCode(() =>
      searchIndex(backend, range, {
        ...options,
        cursor: token,
        typeName: "Other",
      }),
    ),
    wrongOrder: await errorCode(() =>
      searchIndex(backend, range, {
        ...options,
        cursor: token,
        orderBy: [{ field: "score", reverse: true }],
      }),
    ),
    oldCursor: await errorCode(() =>
      searchIndex(backend, range, {
        ...options,
        cursor: btoa(JSON.stringify({ version: 1, offset: 2 })),
      }),
    ),
    missingSecret: await errorCode(() =>
      searchIndex(backend, range, { ...options, cursorCodec: undefined }),
    ),
  };
};

export const runEligibilityAndBudgets = async () => {
  const { backend } = await largeFixture();
  const options: IndexSearchOptions = {
    limit: 3,
    cursorCodec,
    orderBy: [{ field: "score" }],
    limits: {
      sourcePageSize: 16,
      maxSortCandidates: 8,
      maxBackendPages: 80,
      maxCandidates: 1000,
    },
    verifyCandidates: async (ids, budget) => {
      budget.read();
      return ids
        .filter((value) => Number(String(value).slice(2)) >= 500)
        .map((value) => ({
          id: value,
          order: [Math.floor(Number(String(value).slice(2)) / 3)],
        }));
    },
  };
  const first = await searchIndex(backend, range, options);
  const next = await searchIndex(backend, range, {
    ...options,
    cursor: first.cursor,
  });
  const rejectedBudget = await errorCode(() =>
    searchIndex(backend, range, {
      ...options,
      limits: { ...options.limits, maxBackendPages: 5 },
    }),
  );
  const nestedBudget = await errorCode(() =>
    searchIndex(
      backend,
      { or: [eq("group", "even"), eq("group", "odd")] },
      {
        limit: 4,
        cursorCodec,
        limits: { maxBackendPages: 2, sourcePageSize: 2 },
      },
    ),
  );
  const compoundBound = await errorCode(() =>
    searchIndex(backend, range, {
      limit: 1,
      cursorCodec,
      orderBy: [{ field: "score" }, { field: "owner" }],
      limits: { maxSortCandidates: 8, sourcePageSize: 4 },
    }),
  );
  const stalled: CandidateSource = {
    key: "stalled",
    kind: "all",
    read: async (_, budget) => {
      budget.read();
      budget.examine(1);
      return { candidates: [{ id: "hidden" }], cursor: "same" };
    },
  };
  const nonAdvancing = await errorCode(() =>
    searchIndex(
      backend,
      { type: "all" },
      { allItems: stalled, verifyCandidates: async () => [], cursorCodec },
    ),
  );
  const staleOrder = await errorCode(() =>
    searchIndex(backend, range, {
      ...options,
      verifyCandidates: async (ids) =>
        ids.map((value) => ({ id: value, order: [99999] })),
    }),
  );
  return {
    first: first.candidateIds,
    next: next.candidateIds,
    refilled: first.diagnostics.backendPagesRead > 20,
    rejectedBudget,
    nestedBudget,
    compoundBound,
    nonAdvancing,
    staleOrder,
  };
};

export const runOrderedBackendParity = async () => {
  const memory = new StructuredInMemoryBackend();
  const dynamo = new StructuredDdbBackend({
    client: new InMemoryDynamoQueryClient(),
    table: { tableName: "OrderedParity" },
  });
  const s3 = new StructuredS3Backend({
    store: new InMemoryS3IndexObjectStore(),
  });
  const exercise = async (
    values: IndexBackend["values"],
    writer: StructuredWriter,
  ) => {
    const occupancyFields = {
      score: { type: "number" as const },
      group: { type: "string" as const },
    };
    for (let index = 0; index < 30; index++)
      await writer.write(
        id(index),
        {
          group: index % 2 ? "odd" : "even",
          ...(index < 26
            ? { score: Math.floor(index / 3) }
            : index % 2
              ? {}
              : { score: null }),
        },
        { typeName: "Record", occupancyFields },
      );
    const result = await collect(
      { values },
      { type: "all" },
      {
        typeName: "Record",
        limit: 4,
        orderBy: [
          {
            field: "score",
            valueType: "number",
            optional: true,
            reverse: true,
          },
        ],
        allItems: {
          key: "universe",
          kind: "all",
          read: async () => {
            throw new Error(
              "Native field order should avoid canonical universe traversal.",
            );
          },
        },
        occupancyFields,
        limits: {
          maxSortCandidates: 2,
          sourcePageSize: 3,
          maxBackendPages: 80,
        },
      },
    );
    return result.ids;
  };
  const results = await Promise.all([
    exercise(memory, memory),
    exercise(dynamo.reader, dynamo.writer),
    exercise(s3.reader, s3.writer),
  ]);
  return {
    memory: results[0],
    dynamoEqual: JSON.stringify(results[0]) === JSON.stringify(results[1]),
    s3Equal: JSON.stringify(results[0]) === JSON.stringify(results[2]),
  };
};

/** Reproduce the former S3 g1 omission, then repair through the existing ORM workflow. */
export const runS3MissingStateRebuild = async () => {
  const { TypeInfoORMService } = await import("../../TypeInfoORMService");
  const { getTypeInfoORMIndexingConfigFromTypeInfoMap } =
    await import("../../getTypeInfoORMIndexingConfigFromTypeInfoMap");
  const { InMemoryDataItemDBDriver } =
    await import("../InMemoryDataItemDBDriver");
  const { InMemoryItemRelationshipDBDriver } =
    await import("../InMemoryItemRelationshipDBDriver");
  const { ItemRelationshipInfoIdentifyingKeys } =
    await import("../../../../common/ItemRelationshipInfoTypes");
  const { rebuildStructuredOccupancy } =
    await import("../../rebuildStructuredOccupancy");
  const { qualifyIndexField } =
    await import("../../../Indexing/fieldQualification");
  const store = new InMemoryS3IndexObjectStore();
  let legacy = true;
  const put = store.put.bind(store);
  store.put = async (key, value, options) =>
    legacy &&
    (key.startsWith("structured-missing/") ||
      key.startsWith("structured-occupancy/"))
      ? { etag: "legacy-omission" }
      : put(key, value, options);
  const backend = new StructuredS3Backend({ store });
  let next = 0;
  const driver = new InMemoryDataItemDBDriver<Record<string, any>, "id">({
    tableName: "Repair",
    uniquelyIdentifyingFieldName: "id",
    generateUniqueIdentifier: () => String(++next),
  });
  const relationships = new InMemoryItemRelationshipDBDriver({
    tableName: "Relationships",
    uniquelyIdentifyingFieldName: ItemRelationshipInfoIdentifyingKeys.id,
  });
  const typeInfoMap: TypeInfoMap = {
    Record: {
      primaryField: "id",
      fields: {
        id: { type: "string", array: false, readonly: false, optional: false },
        score: {
          type: "number",
          array: false,
          readonly: false,
          optional: true,
          tags: { indexed: { exact: true, range: true } },
        },
      },
    },
  };
  const orm = new TypeInfoORMService({
    cursorSecret: secret,
    typeInfoMap,
    getDriver: () => driver,
    getRelationshipDriver: () => relationships,
    useDAC: false,
    indexing: getTypeInfoORMIndexingConfigFromTypeInfoMap(typeInfoMap, {
      backend: { values: backend.reader, valueWriter: backend.writer },
    }),
  });
  await orm.create("Record", { score: 2 });
  await orm.create("Record", {});
  const scoreField = qualifyIndexField("Record", "score");
  const before = await backend.reader.missing!.all("g1", scoreField, {
    limit: 10,
  });
  legacy = false;
  const rebuilt = await rebuildStructuredOccupancy({
    orm,
    controller: backend.occupancyMaintenance,
    generation: "g2",
    typeNames: ["Record"],
    itemsPerPage: 1,
  });
  const after = await backend.reader.missing!.all("g2", scoreField, {
    limit: 10,
  });
  const listed = await orm.list("Record", { sortFields: [{ field: "score" }] });
  return {
    before: before.candidateIds,
    after: after.candidateIds,
    processed: rebuilt.processedCount,
    generation: (await backend.occupancyMaintenance.getState())
      .activeGeneration,
    ids: listed.items.map((item) => item.id),
  };
};

export const runSelectiveConjunctionSources = async () => {
  const { backend } = await largeFixture();
  let denseReads = 0,
    sparseReads = 0;
  const source: IndexBackend = {
    values: {
      ...backend.values,
      terms: {
        query: async (field, mode, value, options) => {
          if (field === "group") denseReads++;
          else sparseReads++;
          return backend.values.terms.query(field, mode, value, options);
        },
      },
    },
  };
  const expression: IndexExpression = {
    and: [eq("group", "odd"), eq("owner", "target")],
  };
  const result = await collect(source, expression, {
    limit: 1,
    limits: { sourcePageSize: 8, maxSortCandidates: 8, maxCandidates: 40 },
  });
  return {
    ids: result.ids,
    denseProbedOnce: denseReads === 1,
    sparseResumed: sparseReads <= 3,
    bounded: result.pages.every(
      (page) => page.diagnostics.candidatesExamined <= 20,
    ),
  };
};

export const runNormalizedAndGenerationContinuation = async () => {
  const { values, backend } = await fixture(12);
  const expression: IndexExpression = {
    and: [range, { or: [eq("group", "odd"), eq("group", "even")] }],
  };
  const options: IndexSearchOptions = {
    limit: 2,
    cursorCodec,
    orderBy: [{ field: "score" }],
    limits: { sourcePageSize: 3, maxSortCandidates: 4 },
  };
  const first = await searchIndex(backend, expression, options);
  const reordered: IndexExpression = {
    and: [{ or: [eq("group", "even"), eq("group", "odd")] }, range],
  };
  const next = await searchIndex(backend, reordered, {
    ...options,
    cursor: first.cursor,
  });
  await values.occupancyMaintenance.beginRebuild("g2");
  const page = await values.documents!.list!({ limit: 20 });
  for (const document of page.documents)
    await values.occupancyMaintenance.backfillDocument({
      docId: document.docId,
      fields: document.fields,
      occupancyFields: { score: { type: "number" } },
    });
  await values.occupancyMaintenance.activateRebuild();
  const staleGeneration = await errorCode(() =>
    searchIndex(backend, expression, { ...options, cursor: first.cursor }),
  );
  return {
    first: first.candidateIds,
    next: next.candidateIds,
    staleGeneration,
  };
};

export const runUnicodeOrderAndAtomicPage = async () => {
  const values = new StructuredInMemoryBackend();
  for (const [rowId, name] of [
    ["upper", "Z"],
    ["lower", "a"],
    ["accent", "é"],
    ["private", "\uE000"],
    ["emoji", "😀"],
  ])
    await values.write(rowId, { group: "all", name });
  const ordered = await collect({ values }, eq("group", "all"), {
    limit: 2,
    orderBy: [{ field: "name" }],
    limits: { sourcePageSize: 2, maxSortCandidates: 8 },
  });
  const large = await largeFixture();
  let emissions = 0;
  const error = await errorCode(() =>
    searchIndex(large.backend, range, {
      limit: 1,
      cursorCodec,
      orderBy: [{ field: "score" }],
      limits: { sourcePageSize: 1, maxBackendPages: 5 },
      verifyCandidates: async (ids, budget) => {
        budget.read();
        return ids
          .filter((value) => value === id(0))
          .map((value) => ({ id: value, order: [0] }));
      },
      onEmit: () => emissions++,
    }),
  );
  return { unicode: ordered.ids, error, emissions };
};
