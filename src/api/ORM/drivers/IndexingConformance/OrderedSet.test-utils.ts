import type { TypeInfoMap } from "../../../../common/TypeParsing/TypeInfo";
import {
  searchIndex,
  type CandidateSource,
  type IndexBackend,
  type IndexCandidatePage,
  type IndexExpression,
  type IndexOrderBy,
  type IndexSearchOptions,
} from "../../../Indexing/query";
import type { StructuredWriter } from "../../../Indexing/structured/Handlers";
import type { DocId } from "../../../Indexing/Types";
import { InMemoryDynamoQueryClient } from "../DynamoDBDataItemDBDriver/Indexing/InMemoryDynamoQueryClient.test-utils";
import { StructuredDdbBackend } from "../DynamoDBDataItemDBDriver/Indexing/StructuredDdbBackend";
import { StructuredInMemoryBackend } from "../InMemoryDataItemDBDriver/Indexing/StructuredInMemoryBackend";
import { InMemoryS3IndexObjectStore } from "../S3FileItemDBDriver/Indexing/S3IndexObjectStore.test-utils";
import { StructuredS3Backend } from "../S3FileItemDBDriver/Indexing/StructuredS3Backend";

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
      sourcePageSize: 8,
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
    sourcePageSize: 16,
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
        page.diagnostics.bufferedCandidates <= 16 + 17,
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
    sourcePageSize: 16,
  });
  return {
    total: result.ids.length,
    unique: new Set(result.ids).size,
    correct: result.ids.every((value, index) => value === id(index)),
    streamed: result.pages.every(
      (page) => page.diagnostics.executionStrategy === "membershipFirst",
    ),
    bounded: result.pages.every(
      (page) => page.diagnostics.bufferedCandidates <= 16 + 23,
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
    sourcePageSize: 2,
  });
  const typed = await collect(backend, eq("name", "b"), {
    limit: 1,
    orderBy: [{ field: "score" }],
    sourcePageSize: 2,
  });
  return {
    compound: result.ids,
    typed: typed.ids,
    terminal: !result.pages.at(-1)!.cursor,
  };
};

export const runPositionValidation = async () => {
  const { backend } = await fixture(1000);
  const options: IndexSearchOptions = {
    limit: 2,
    orderBy: [{ field: "score", valueType: "number" }],
    sourcePageSize: 64,
  };
  const first = await searchIndex(backend, range, options);
  const position = JSON.parse(first.cursor!);
  const fresh = await fixture(1000);
  const next = await searchIndex(fresh.backend, range, {
    ...options,
    cursor: first.cursor,
  });
  const bad = [
    null,
    {},
    { ...position, ready: [] },
    { ...position, after: { ...position.after, pending: [] } },
    { ...position, after: { id: {}, order: [0] } },
    { ...position, after: { id: "x", order: [] } },
    { ...position, after: { id: "x", order: ["0"] } },
    { ...position, version: 2 },
    { ...position, after: { id: "x", order: [null, null] } },
  ];
  const errors: string[] = [];
  for (const value of bad)
    errors.push(
      await errorCode(() =>
        searchIndex(backend, range, {
          ...options,
          cursor: JSON.stringify(value),
        }),
      ),
    );
  const fabricated = JSON.stringify({
    ...position,
    after: { id: id(900), order: [300] },
  });
  const deep = await searchIndex(fresh.backend, range, {
    ...options,
    cursor: fabricated,
    sourcePageSize: 8,
  });
  return {
    next: next.candidateIds,
    exactPosition:
      Object.keys(position).sort().join() === "after,query,version" &&
      Object.keys(position.after).sort().join() === "id,order" &&
      position.after.id === id(1) &&
      JSON.stringify(position.after.order) === "[0]",
    bounded: first.cursor!.length < 200,
    malformed: errors.every((error) => error === "INDEX_QUERY_INVALID_CURSOR"),
    wrongType: await errorCode(() =>
      searchIndex(backend, range, {
        ...options,
        cursor: first.cursor,
        typeName: "Other",
      }),
    ),
    wrongOrder: await errorCode(() =>
      searchIndex(backend, range, {
        ...options,
        cursor: first.cursor,
        orderBy: [{ field: "score", reverse: true }],
      }),
    ),
    oldCursor: await errorCode(() =>
      searchIndex(backend, range, {
        ...options,
        cursor: JSON.stringify({ version: 1, offset: 2 }),
      }),
    ),
    fabricated: deep.candidateIds,
    deepBounded:
      deep.diagnostics.candidatesExamined <= 16 &&
      deep.diagnostics.backendPagesRead <= 4,
  };
};

export const runEligibilityAndSourceFailures = async () => {
  const { backend } = await largeFixture();
  const options: IndexSearchOptions = {
    limit: 3,
    orderBy: [{ field: "score" }],
    sourcePageSize: 16,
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
  const compound = await searchIndex(backend, range, {
    limit: 1,
    orderBy: [{ field: "score" }, { field: "owner" }],
  });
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
      { allItems: stalled, verifyCandidates: async () => [] },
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
    compound: compound.candidateIds,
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
        sourcePageSize: 3,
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
    typeInfoMap,
    getDriver: () => driver,
    getRelationshipDriver: () => relationships,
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
    sourcePageSize: 8,
  });
  return {
    ids: result.ids,
    denseProbePerRequest: denseReads <= result.pages.length,
    sparseSeekBounded: sparseReads <= result.pages.length * 2,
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
    orderBy: [{ field: "score" }],
    sourcePageSize: 3,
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
    generationReconstructed: staleGeneration === "none",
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
    sourcePageSize: 2,
  });
  const large = await largeFixture();
  let emissions = 0;
  let checks = 0;
  const error = await errorCode(() =>
    searchIndex(large.backend, range, {
      limit: 1,
      orderBy: [{ field: "score" }],
      sourcePageSize: 1,
      verifyCandidates: async (ids, budget) => {
        budget.read();
        if (++checks === 6) throw new Error("verification failed");
        return ids
          .filter((value) => value === id(0))
          .map((value) => ({ id: value, order: [0] }));
      },
      onEmit: () => emissions++,
    }),
  );
  return { unicode: ordered.ids, error, emissions };
};

/** Deep logical seeks touch only the boundary tie/cells and a bounded next batch. */
export const runDeepSeekDriverParity = async () => {
  const memory = new StructuredInMemoryBackend();
  const client = new InMemoryDynamoQueryClient();
  const store = new InMemoryS3IndexObjectStore();
  const ddb = new StructuredDdbBackend({
    client,
    table: { tableName: "SeekParity" },
  });
  const s3 = new StructuredS3Backend({ store });
  const variants = [
    { reader: memory, writer: memory, fresh: () => memory },
    {
      reader: ddb.reader,
      writer: ddb.writer,
      fresh: () =>
        new StructuredDdbBackend({ client, table: { tableName: "SeekParity" } })
          .reader,
    },
    {
      reader: s3.reader,
      writer: s3.writer,
      fresh: () => new StructuredS3Backend({ store }).reader,
    },
  ];
  const outputs: unknown[] = [];
  for (const variant of variants) {
    const fields = {
      score: { type: "number" as const },
      bucket: { type: "number" as const },
    };
    for (let index = 159; index >= 0; index--)
      await variant.writer.write(
        id(index),
        {
          bucket: 1,
          ...(index < 152
            ? { score: Math.floor(index / 4) }
            : index % 2
              ? {}
              : { score: null }),
        },
        { typeName: "Record", occupancyFields: fields },
      );
    const options: IndexSearchOptions = {
      typeName: "Record",
      limit: 1,
      orderBy: [{ field: "score", valueType: "number", optional: true }],
      occupancyFields: fields,
      sourcePageSize: 32,
    };
    const expression = eq("bucket", 1);
    const first = await searchIndex(
      { values: variant.reader },
      expression,
      options,
    );
    const query = JSON.parse(first.cursor!).query;
    const deep = await searchIndex({ values: variant.fresh() }, expression, {
      ...options,
      cursor: JSON.stringify({
        version: 3,
        query,
        after: { id: id(141), order: [35] },
      }),
    });
    const missing = await searchIndex({ values: variant.fresh() }, expression, {
      ...options,
      cursor: JSON.stringify({
        version: 3,
        query,
        after: { id: id(155), order: [null] },
      }),
    });
    const reverseOptions = {
      ...options,
      orderBy: [{ ...options.orderBy![0], reverse: true }],
    };
    const reversed = await collect(
      { values: variant.fresh() },
      expression,
      reverseOptions,
    );
    const forward = await collect(
      { values: variant.fresh() },
      expression,
      options,
    );
    const expected = Array.from({ length: 160 }, (_, index) => id(index));
    const expectedReverse = [...expected.slice(0, 152)]
      .reverse()
      .concat([...expected.slice(152)].reverse());
    const boundary = JSON.parse(deep.cursor!).after;
    outputs.push({
      deep: deep.candidateIds,
      missing: missing.candidateIds,
      costBounded:
        deep.diagnostics.candidatesExamined <= 36 &&
        deep.diagnostics.backendPagesRead <= 6,
      forward: JSON.stringify(forward.ids) === JSON.stringify(expected),
      reverse: JSON.stringify(reversed.ids) === JSON.stringify(expectedReverse),
      positionOnly:
        Object.keys(JSON.parse(deep.cursor!)).sort().join() ===
          "after,query,version" &&
        JSON.stringify(boundary) ===
          JSON.stringify({ id: id(142), order: [35] }),
    });
  }
  return {
    memory: outputs[0],
    dynamoEqual: JSON.stringify(outputs[0]) === JSON.stringify(outputs[1]),
    s3Equal: JSON.stringify(outputs[0]) === JSON.stringify(outputs[2]),
  };
};

/** Every overlapping OR child seeks to the same identity boundary; heads stay local. */
export const runWideUnionPositions = async () => {
  const { backend } = await fixture(1000);
  const expression: IndexExpression = {
    or: Array.from({ length: 16 }, (_, index) =>
      eq("tags", index % 2 ? "a" : "b"),
    ).map((leaf) => ({ ...leaf, mode: "contains" }) as IndexExpression),
  };
  const options: IndexSearchOptions = {
    limit: 2,
    sourcePageSize: 64,
  };
  const first = await searchIndex(backend, expression, options);
  const token = JSON.parse(first.cursor!);
  const deep = await searchIndex(backend, expression, {
    ...options,
    cursor: JSON.stringify({ ...token, after: { id: id(900), order: [] } }),
  });
  const results = await collect(backend, expression, {
    ...options,
    limit: 19,
  });
  return {
    ids: deep.candidateIds,
    total: results.ids.length,
    unique: new Set(results.ids).size,
    terminal: !results.pages.at(-1)?.cursor,
    bounded:
      deep.diagnostics.candidatesExamined <= 1152 &&
      deep.diagnostics.backendPagesRead <= 160,
    tokens: results.pages.every(
      (page) =>
        !page.cursor ||
        (Object.keys(JSON.parse(page.cursor)).sort().join() ===
          "after,query,version" &&
          Object.keys(JSON.parse(page.cursor).after).sort().join() ===
            "id,order" &&
          page.cursor.length < 200),
    ),
  };
};

/** Live keysets re-seek current data; moving an unconsumed row ahead does not pin old buffers. */
export const runLivePositionSeek = async () => {
  const { values, backend } = await fixture(10);
  const options: IndexSearchOptions = {
    limit: 2,
    orderBy: [{ field: "score", valueType: "number" }],
    sourcePageSize: 64,
  };
  const first = await searchIndex(backend, range, options);
  await values.write(id(2), { score: 99 });
  await values.write("before", { score: 0 });
  const ids: DocId[] = [];
  let cursor = first.cursor;
  let pages = 0;
  do {
    const page = await searchIndex({ values }, range, { ...options, cursor });
    ids.push(...page.candidateIds);
    cursor = page.cursor;
    if (++pages > 10) throw new Error("Live seek failed termination");
  } while (cursor);
  return {
    first: first.candidateIds,
    remaining: ids,
    terminal: !cursor,
    unique: new Set(ids).size === ids.length,
  };
};

/** Stream beyond the former read and candidate ceilings with bounded exact order. */
export const runLargeExactSelection = async () => {
  const domainSize = 10_560;
  const source: CandidateSource = {
    key: "unordered",
    kind: "all",
    read: async ({ cursor, limit }, execution) => {
      const start = Number(cursor ?? 0);
      const end = Math.min(start + limit, domainSize);
      execution.read();
      const candidates = Array.from({ length: end - start }, (_, index) => ({
        id: (start + index) % 5_280,
      }));
      execution.examine(candidates.length);
      return { candidates, cursor: end < domainSize ? String(end) : undefined };
    },
  };
  const { backend } = await fixture(1);
  const expression = { type: "all" } as const;
  const options: IndexSearchOptions = {
    limit: 3,
    allItems: source,
    orderBy: [{ field: "rank", reverse: true }, { field: "name" }],
    verifyCandidates: async (ids) =>
      ids.map((id) => ({
        id,
        order: [Math.floor(Number(id) / 2), "x".repeat(5_000)],
      })),
  };
  const first = await searchIndex(backend, expression, options);
  const next = await searchIndex(backend, expression, {
    ...options,
    cursor: first.cursor,
  });
  const wide = await searchIndex(backend, expression, {
    ...options,
    limit: 1_025,
  });
  return {
    first: first.candidateIds,
    next: next.candidateIds,
    wide: wide.candidateIds.length,
    distinct: new Set(wide.candidateIds).size,
    longPosition: first.cursor!.length > 4_096,
    verifiedDomain: first.diagnostics.candidatesExamined === domainSize,
    reads: first.diagnostics.backendPagesRead > 256,
    bounded: first.diagnostics.bufferedCandidates <= 36,
  };
};

/** The ordered batch, staged ordered page, and paused exact heap overlap. */
export const runInterleavedCandidateBufferPeak = async () => {
  const { backend } = await fixture(100);
  const expression = eq("group", "even");
  const options: IndexSearchOptions = {
    limit: 5,
    orderBy: [{ field: "score", valueType: "number" }],
    sourcePageSize: 8,
  };
  const page = await searchIndex(backend, expression, options);
  const next = await searchIndex(backend, expression, {
    ...options,
    cursor: page.cursor,
  });
  return {
    // The winning ordered read holds eight raw candidates and five staged
    // results while the exact heap retains six (five winners and a lookahead).
    peak: page.diagnostics.bufferedCandidates,
    strategy: page.diagnostics.executionStrategy,
    first: page.candidateIds,
    next: next.candidateIds,
  };
};
