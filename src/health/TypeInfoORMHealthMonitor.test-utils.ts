import {
  createIndexBackend,
  qualifyIndexField,
  searchLossy,
} from "../api/Indexing";
import { searchStructured } from "../api/Indexing/structured/SearchStructured";
import {
  TypeInfoORMService,
  getTypeInfoORMIndexingConfigFromTypeInfoMap,
} from "../api/ORM";
import {
  InMemoryDataItemDBDriver,
  InMemoryItemRelationshipDBDriver,
  type DataItemDBDriver,
} from "../api/ORM/drivers";
import {
  FullTextMemoryBackend,
  StructuredInMemoryBackend,
} from "../api/ORM/drivers/InMemoryDataItemDBDriver/Indexing";
import { ItemRelationshipInfoIdentifyingKeys } from "../common/ItemRelationshipInfoTypes";
import {
  ComparisonOperators,
  type SearchCriteria,
} from "../common/SearchTypes";
import type {
  TypeInfoDataItem,
  TypeInfoMap,
} from "../common/TypeParsing/TypeInfo";
import { DriverHealthStore } from "./DriverHealthStore";
import { TypeInfoORMHealthMonitor } from "./TypeInfoORMHealthMonitor";
import { TypeInfoORMHealthOperationRecorder } from "./TypeInfoORMHealthOperationRecorder";
import type { HealthRecord, HealthStore } from "./Types";

type Book = {
  id: string;
  title?: string;
  slug: string;
  rating: number;
};

type Legacy = {
  id: string;
  label: string;
  rank: number;
};

const getBookTypeInfoV1 = (): TypeInfoMap => ({
  Book: {
    primaryField: "id",
    fields: {
      id: {
        type: "string",
        array: false,
        readonly: false,
        optional: false,
        tags: { primaryField: true },
      },
      title: {
        type: "string",
        array: false,
        readonly: false,
        optional: false,
        tags: { indexed: { text: true } },
      },
      slug: {
        type: "string",
        array: false,
        readonly: false,
        optional: false,
      },
      rating: {
        type: "number",
        array: false,
        readonly: false,
        optional: false,
        tags: { indexed: { exact: true, range: true } },
      },
    },
  },
});

const getBookTypeInfoV2 = (): TypeInfoMap => ({
  Book: {
    primaryField: "id",
    fields: {
      id: {
        type: "string",
        array: false,
        readonly: false,
        optional: false,
        tags: { primaryField: true },
      },
      slug: {
        type: "string",
        array: false,
        readonly: false,
        optional: false,
        tags: { indexed: { text: true } },
      },
      rating: {
        type: "number",
        array: false,
        readonly: false,
        optional: false,
        tags: { indexed: { exact: true, range: true } },
      },
    },
  },
});

const getLegacyTypeInfo = (): TypeInfoMap => ({
  Legacy: {
    primaryField: "id",
    fields: {
      id: {
        type: "string",
        array: false,
        readonly: false,
        optional: false,
        tags: { primaryField: true },
      },
      label: {
        type: "string",
        array: false,
        readonly: false,
        optional: false,
        tags: { indexed: { text: true } },
      },
      rank: {
        type: "number",
        array: false,
        readonly: false,
        optional: false,
        tags: { indexed: { exact: true, range: true } },
      },
    },
  },
});

const mergeTypeInfoMaps = (...maps: TypeInfoMap[]): TypeInfoMap =>
  Object.assign({}, ...maps);

const createOrm = (
  typeInfoMap: TypeInfoMap,
  drivers: Record<string, DataItemDBDriver<any, any>>,
  fullTextBackend: FullTextMemoryBackend,
  structuredBackend: StructuredInMemoryBackend,
  onOperation?: (event: any) => void,
): TypeInfoORMService =>
  new TypeInfoORMService({
    typeInfoMap,
    getDriver: (typeName) => drivers[typeName],
    getRelationshipDriver: () =>
      new InMemoryItemRelationshipDBDriver({
        tableName: "HealthRelationships",
        uniquelyIdentifyingFieldName: ItemRelationshipInfoIdentifyingKeys.id,
      }),
    indexing: getTypeInfoORMIndexingConfigFromTypeInfoMap(typeInfoMap, {
      backend: createIndexBackend({
        values: structuredBackend,
        valueWriter: structuredBackend,
        text: fullTextBackend,
      }),
      allowFullScanFallback: true,
    }),
    ...(onOperation ? { observability: { onOperation } } : {}),
  });

const createHealthStore = () => {
  let counter = 0;
  const driver = new InMemoryDataItemDBDriver<HealthRecord, "id">({
    tableName: "Health",
    uniquelyIdentifyingFieldName: "id",
    generateUniqueIdentifier: () => `health-${++counter}`,
  });
  return new DriverHealthStore(driver);
};

const queryTextIds = async (
  backend: FullTextMemoryBackend,
  typeName: string,
  fieldName: string,
  query: string,
): Promise<Array<string | number>> =>
  (
    await searchLossy({
      backend,
      indexField: qualifyIndexField(typeName, fieldName),
      query,
      limit: 20,
    })
  ).docIds;

const queryStructuredIds = async (
  backend: StructuredInMemoryBackend,
  typeName: string,
  fieldName: string,
  value: string | number,
): Promise<Array<string | number>> =>
  (
    await searchStructured(
      backend,
      {
        type: "term",
        field: qualifyIndexField(typeName, fieldName),
        mode: "eq",
        value,
      },
      { limit: 20 },
    )
  ).candidateIds;

export const runHealthOrphanRepairScenario = async () => {
  let counter = 0;
  const driver = new InMemoryDataItemDBDriver<Book, "id">({
    tableName: "Books",
    uniquelyIdentifyingFieldName: "id",
    generateUniqueIdentifier: () => `book-${++counter}`,
  });
  const fullTextBackend = new FullTextMemoryBackend();
  const structuredBackend = new StructuredInMemoryBackend();
  const orm = createOrm(
    getBookTypeInfoV1(),
    { Book: driver },
    fullTextBackend,
    structuredBackend,
  );
  const id = await orm.create("Book", {
    title: "Orphan Alpha",
    slug: "orphan-alpha",
    rating: 7,
  } as TypeInfoDataItem);

  await driver.deleteItem(id);
  const store = createHealthStore();
  const monitor = new TypeInfoORMHealthMonitor({
    orm,
    store,
    maxIndexDocumentsPerRun: 20,
    maxRepairsPerRun: 10,
  });

  const preview = await monitor.preview();
  const previewStillIndexed = {
    text: await queryTextIds(fullTextBackend, "Book", "title", "Orphan"),
    structured: await queryStructuredIds(
      structuredBackend,
      "Book",
      "rating",
      7,
    ),
  };
  const repair = await monitor.repair();
  const afterRepair = {
    text: await queryTextIds(fullTextBackend, "Book", "title", "Orphan"),
    structured: await queryStructuredIds(
      structuredBackend,
      "Book",
      "rating",
      7,
    ),
  };
  const repeated = await monitor.repair();

  return {
    previewDetected: preview.orphanFindingCount > 0,
    previewStillIndexed,
    repairDidWork: repair.repairedCount > 0,
    afterRepair,
    repeatedRepairCount: repeated.repairedCount,
  };
};

export const runHealthIndexRaceGuardScenario = async () => {
  let counter = 0;
  const driver = new InMemoryDataItemDBDriver<Book, "id">({
    tableName: "RaceBooks",
    uniquelyIdentifyingFieldName: "id",
    generateUniqueIdentifier: () => `race-${++counter}`,
  });
  const fullTextBackend = new FullTextMemoryBackend();
  const structuredBackend = new StructuredInMemoryBackend();
  const orm = createOrm(
    getBookTypeInfoV1(),
    { Book: driver },
    fullTextBackend,
    structuredBackend,
  );
  const id = await orm.create("Book", {
    title: "Race Original",
    slug: "race-original",
    rating: 1,
  } as TypeInfoDataItem);
  const page = await structuredBackend.documents?.list?.({ limit: 10 });
  const audited = page?.documents.find((document) => document.docId === id);

  await driver.deleteItem(id);
  await structuredBackend.write(
    id,
    {
      [qualifyIndexField("Book", "rating")]: 99,
    },
    { typeName: "Book" },
  );

  const cleanup = await orm.cleanupOrphanedIndexState("Book", id, {
    structuredVersion: audited?.version,
  });

  return {
    status: cleanup.status,
    newerIndexIds: await queryStructuredIds(
      structuredBackend,
      "Book",
      "rating",
      99,
    ),
  };
};

export const runHealthBoundedContinuationScenario = async () => {
  let counter = 0;
  const driver = new InMemoryDataItemDBDriver<Book, "id">({
    tableName: "BoundedBooks",
    uniquelyIdentifyingFieldName: "id",
    generateUniqueIdentifier: () => `bounded-${++counter}`,
  });
  const fullTextBackend = new FullTextMemoryBackend();
  const structuredBackend = new StructuredInMemoryBackend();
  const orm = createOrm(
    getBookTypeInfoV1(),
    { Book: driver },
    fullTextBackend,
    structuredBackend,
  );

  for (let index = 0; index < 3; index += 1) {
    const id = await orm.create("Book", {
      title: `Bounded ${index}`,
      slug: `bounded-${index}`,
      rating: index,
    } as TypeInfoDataItem);
    await driver.deleteItem(id);
  }

  const store = createHealthStore();
  const monitor = new TypeInfoORMHealthMonitor({
    orm,
    store,
    maxIndexDocumentsPerRun: 1,
    indexPageSize: 1,
  });
  const examinedCounts: number[] = [];
  const runIds: string[] = [];
  let completed = false;

  for (let runIndex = 0; runIndex < 20; runIndex += 1) {
    const result = await monitor.preview();
    examinedCounts.push(result.examinedCount);
    runIds.push(result.runId);
    if (!result.continuation) {
      completed = true;
      break;
    }
  }

  const records = await store.listRecords({ itemsPerPage: 100 });
  const runRecordCount = records.records.filter(
    (record) => record.kind === "run",
  ).length;

  return {
    completed,
    usedMultipleRuns: examinedCounts.length > 1,
    stayedWithinBudget: examinedCounts.every((count) => count <= 1),
    reusedLogicalRun: new Set(runIds).size === 1,
    runRecordCount,
  };
};

export const runHealthRepairCapContinuationScenario = async () => {
  let counter = 0;
  const driver = new InMemoryDataItemDBDriver<Book, "id">({
    tableName: "RepairCapBooks",
    uniquelyIdentifyingFieldName: "id",
    generateUniqueIdentifier: () => `repair-cap-${++counter}`,
  });
  const fullTextBackend = new FullTextMemoryBackend();
  const structuredBackend = new StructuredInMemoryBackend();
  const typeInfoMap = structuredClone(getBookTypeInfoV1());
  const titleField = typeInfoMap.Book.fields?.title;

  if (!titleField) {
    throw new Error("Book title TypeInfo field is required.");
  }

  delete titleField.tags;

  const orm = createOrm(
    typeInfoMap,
    { Book: driver },
    fullTextBackend,
    structuredBackend,
  );
  const ratings = Array.from({ length: 7 }, (_, index) => index);

  for (const rating of ratings) {
    const id = await orm.create("Book", {
      title: `Repair Cap ${rating}`,
      slug: `repair-cap-${rating}`,
      rating,
    } as TypeInfoDataItem);
    await driver.deleteItem(id);
  }

  const monitor = new TypeInfoORMHealthMonitor({
    orm,
    store: createHealthStore(),
    maxIndexDocumentsPerRun: 3,
    indexPageSize: 3,
    maxRepairsPerRun: 2,
  });
  const repairedCounts: number[] = [];
  let completed = false;

  for (let runIndex = 0; runIndex < 20; runIndex += 1) {
    const result = await monitor.repair();
    repairedCounts.push(result.repairedCount);

    if (!result.continuation) {
      completed = true;
      break;
    }
  }

  const remainingIndexedIds: Array<string | number> = [];

  for (const rating of ratings) {
    remainingIndexedIds.push(
      ...(await queryStructuredIds(
        structuredBackend,
        "Book",
        "rating",
        rating,
      )),
    );
  }

  return {
    completed,
    usedMultipleRuns: repairedCounts.length > 1,
    stayedWithinRepairBudget: repairedCounts.every((count) => count <= 2),
    repairedAllOrphans:
      repairedCounts.reduce((total, count) => total + count, 0) ===
      ratings.length,
    remainingIndexedIds: Array.from(new Set(remainingIndexedIds)).sort(),
  };
};

export const runHealthLegacyMaintenanceCursorResetScenario = async () => {
  const orm = createOrm(
    getBookTypeInfoV1(),
    {
      Book: new InMemoryDataItemDBDriver<Book, "id">({
        tableName: "LegacyCursorBooks",
        uniquelyIdentifyingFieldName: "id",
        generateUniqueIdentifier: () => "unused",
      }),
    },
    new FullTextMemoryBackend(),
    new StructuredInMemoryBackend(),
  );
  const store = createHealthStore();

  await store.putRecord("health:index-audit:preview", {
    kind: "checkpoint",
    status: "running",
    operation: "indexAudit",
    data: {
      structuredCursor: "legacy-maintenance-cursor",
      structuredComplete: false,
      textComplete: true,
      canonicalComplete: true,
    },
  });

  const monitor = new TypeInfoORMHealthMonitor({
    orm,
    store,
    maxIndexDocumentsPerRun: 10,
  });
  const result = await monitor.preview();
  const checkpoint = await store.readRecord("health:index-audit:preview");

  return {
    completed: !result.continuation,
    checkpointCursorVersion: checkpoint?.data?.indexCursorVersion,
    staleStructuredCursorCleared:
      checkpoint?.data?.structuredCursor === undefined,
  };
};

export const runHealthRetentionDoesNotBlockContinuationScenario = async () => {
  const store = createHealthStore();

  for (let index = 0; index < 5; index += 1) {
    await store.createRecord({
      kind: "run",
      status: "complete",
      operation: "indexAudit",
      expiresAt: Date.now() + 60_000,
    });
  }

  const orm = createOrm(
    getBookTypeInfoV1(),
    {
      Book: new InMemoryDataItemDBDriver<Book, "id">({
        tableName: "RetentionBooks",
        uniquelyIdentifyingFieldName: "id",
        generateUniqueIdentifier: () => "unused",
      }),
    },
    new FullTextMemoryBackend(),
    new StructuredInMemoryBackend(),
  );
  const monitor = new TypeInfoORMHealthMonitor({
    orm,
    store,
    retentionPageSize: 2,
  });

  const first = await monitor.preview();
  const firstCheckpoint = await store.readRecord("health:index-audit:preview");
  const firstRetentionCursor =
    typeof firstCheckpoint?.data?.retentionCursor === "string"
      ? firstCheckpoint.data.retentionCursor
      : undefined;

  const second = await monitor.preview();
  const secondCheckpoint = await store.readRecord("health:index-audit:preview");
  const secondRetentionCursor =
    typeof secondCheckpoint?.data?.retentionCursor === "string"
      ? secondCheckpoint.data.retentionCursor
      : undefined;

  return {
    firstContinuation: first.continuation,
    firstRetentionCursorPresent: !!firstRetentionCursor,
    secondContinuation: second.continuation,
    retentionCursorAdvanced:
      !!firstRetentionCursor &&
      !!secondRetentionCursor &&
      firstRetentionCursor !== secondRetentionCursor,
  };
};

export const runHealthCurrentDefinitionScenario = async () => {
  let bookCounter = 0;
  let legacyCounter = 0;
  const bookDriver = new InMemoryDataItemDBDriver<Book, "id">({
    tableName: "SchemaBooks",
    uniquelyIdentifyingFieldName: "id",
    generateUniqueIdentifier: () => `schema-book-${++bookCounter}`,
  });
  const legacyDriver = new InMemoryDataItemDBDriver<Legacy, "id">({
    tableName: "Legacy",
    uniquelyIdentifyingFieldName: "id",
    generateUniqueIdentifier: () => `legacy-${++legacyCounter}`,
  });
  const drivers = {
    Book: bookDriver as DataItemDBDriver<any, any>,
    Legacy: legacyDriver as DataItemDBDriver<any, any>,
  };
  const fullTextBackend = new FullTextMemoryBackend();
  const structuredBackend = new StructuredInMemoryBackend();
  const store = createHealthStore();
  const v1Map = mergeTypeInfoMaps(getBookTypeInfoV1(), getLegacyTypeInfo());
  v1Map.Book.fields!.title.tags!.indexed = { text: true, exact: true };
  const ormV1 = createOrm(v1Map, drivers, fullTextBackend, structuredBackend);
  const bookId = await ormV1.create("Book", {
    title: "Old Title",
    slug: "new-slug",
    rating: 5,
  } as TypeInfoDataItem);
  const legacyId = await ormV1.create("Legacy", {
    label: "Legacy Label",
    rank: 4,
  } as TypeInfoDataItem);

  await new TypeInfoORMHealthMonitor({ orm: ormV1, store }).preview();

  const ormV2 = createOrm(
    getBookTypeInfoV2(),
    drivers,
    fullTextBackend,
    structuredBackend,
  );
  const monitorV2 = new TypeInfoORMHealthMonitor({
    orm: ormV2,
    store,
    maxIndexDocumentsPerRun: 50,
    maxRepairsPerRun: 50,
  });

  const before = await bookDriver.readItem(bookId);
  let repairs = 0;
  for (let pass = 0; pass < 12; pass++) {
    const result = await monitorV2.repair();
    repairs += result.repairedCount + result.reindexedItemCount;
    if (!result.continuation) break;
  }
  const legacy = await legacyDriver.readItem(legacyId);
  return {
    repairs,
    oldTitle: await queryTextIds(fullTextBackend, "Book", "title", "Old"),
    oldExact: await queryStructuredIds(
      structuredBackend,
      "Book",
      "title",
      "Old Title",
    ),
    newSlug: await queryTextIds(fullTextBackend, "Book", "slug", "new"),
    rating: await queryStructuredIds(structuredBackend, "Book", "rating", 5),
    unrelated: await queryTextIds(fullTextBackend, "Legacy", "label", "Legacy"),
    canonicalUnchanged:
      JSON.stringify(before) ===
      JSON.stringify(await bookDriver.readItem(bookId)),
    unrelatedCanonical: legacy.id,
  };
};

export const runHealthOperationObservationScenario = async () => {
  let counter = 0;
  const driver = new InMemoryDataItemDBDriver<Book, "id">({
    tableName: "ObservedBooks",
    uniquelyIdentifyingFieldName: "id",
    generateUniqueIdentifier: () => `observed-${++counter}`,
  });
  const observations: Array<{
    operation: string;
    typeName?: string;
    success: boolean;
  }> = [];
  const orm = createOrm(
    getBookTypeInfoV1(),
    { Book: driver },
    new FullTextMemoryBackend(),
    new StructuredInMemoryBackend(),
    (event) => {
      observations.push({
        operation: event.operation,
        typeName: event.typeName,
        success: event.success,
      });
      throw new Error("observability must be isolated");
    },
  );

  const id = await orm.create("Book", {
    title: "Observed",
    slug: "observed",
    rating: 3,
  } as TypeInfoDataItem);
  const item = await orm.read("Book", id);

  return {
    itemId: item.id,
    observations,
  };
};

export const runHealthOperationFindingScenario = async () => {
  let counter = 0;
  const driver = new InMemoryDataItemDBDriver<Book, "id">({
    tableName: "OperationBooks",
    uniquelyIdentifyingFieldName: "id",
    generateUniqueIdentifier: () => `operation-book-${++counter}`,
  });
  const orm = createOrm(
    getBookTypeInfoV1(),
    { Book: driver },
    new FullTextMemoryBackend(),
    new StructuredInMemoryBackend(),
  );
  const store = createHealthStore();
  const recorder = new TypeInfoORMHealthOperationRecorder({
    store,
    slowOperationMs: 100,
  });

  await recorder.observe({
    operation: "list",
    typeName: "Book",
    startedAt: 10,
    durationMs: 250,
    success: true,
    resultCount: 4,
    queryFingerprint: "book-rating-equals",
  });
  await recorder.observe({
    operation: "list",
    typeName: "Book",
    startedAt: 15,
    durationMs: 300,
    success: true,
    resultCount: 2,
    queryFingerprint: "book-rating-equals",
  });
  await recorder.observe({
    operation: "read",
    typeName: "Book",
    startedAt: 20,
    durationMs: 10,
    success: false,
  });

  const monitor = new TypeInfoORMHealthMonitor({
    orm,
    store,
    maxIndexDocumentsPerRun: 10,
    retentionPageSize: 50,
  });
  const first = await monitor.preview();
  const second = await monitor.preview();
  const records = await store.listRecords({ itemsPerPage: 50 });
  const scopes = records.records
    .filter((record) => record.kind === "finding")
    .map((record) => record.scope)
    .filter((scope): scope is string => !!scope)
    .sort();
  const stats = records.records
    .filter((record) => record.kind === "stats")
    .map((record) => ({
      operation: record.operation,
      count: record.count,
      maxDurationMs: record.data?.maxDurationMs,
      totalDurationMs: record.data?.totalDurationMs,
      failureCount: record.data?.failureCount,
      queryFingerprint: record.data?.queryFingerprint,
    }))
    .sort((left, right) =>
      String(left.operation) < String(right.operation) ? -1 : 1,
    );
  const rawOperationCount = records.records.filter(
    (record) => record.kind === "operation",
  ).length;

  return {
    first: {
      slow: first.slowOperationFindingCount,
      failed: first.failedOperationFindingCount,
      processed: first.operationRecordsProcessedCount,
    },
    second: {
      slow: second.slowOperationFindingCount,
      failed: second.failedOperationFindingCount,
      processed: second.operationRecordsProcessedCount,
    },
    scopes,
    stats,
    rawOperationCount,
  };
};

export const runHealthQueryFingerprintScenario = async () => {
  const driver = new InMemoryDataItemDBDriver<Book, "id">({
    tableName: "FingerprintBooks",
    uniquelyIdentifyingFieldName: "id",
    generateUniqueIdentifier: () => "unused",
  });
  const fingerprints: string[] = [];
  const orm = createOrm(
    getBookTypeInfoV1(),
    { Book: driver },
    new FullTextMemoryBackend(),
    new StructuredInMemoryBackend(),
    (event) => {
      if (event.queryFingerprint) {
        fingerprints.push(event.queryFingerprint);
      }
    },
  );

  const getCriteria = (value: number): SearchCriteria => ({
    and: [
      {
        fieldName: "rating",
        operator: ComparisonOperators.EQUALS,
        value,
      },
    ],
  });

  await orm.list("Book", {
    criteria: getCriteria(12345),
    itemsPerPage: 5,
  });
  await orm.list("Book", {
    criteria: getCriteria(67890),
    itemsPerPage: 5,
  });

  return {
    fingerprintCount: fingerprints.length,
    sameShape: fingerprints[0] === fingerprints[1],
    containsFirstValue: fingerprints.some((value) => value.includes("12345")),
    containsSecondValue: fingerprints.some((value) => value.includes("67890")),
  };
};

export const runHealthMissingIndexRepairScenario = async () => {
  let counter = 0;
  const driver = new InMemoryDataItemDBDriver<Book, "id">({
    tableName: "MissingIndexBooks",
    uniquelyIdentifyingFieldName: "id",
    generateUniqueIdentifier: () => `missing-index-book-${++counter}`,
  });
  const fullTextBackend = new FullTextMemoryBackend();
  const structuredBackend = new StructuredInMemoryBackend();
  const orm = createOrm(
    getBookTypeInfoV1(),
    { Book: driver },
    fullTextBackend,
    structuredBackend,
  );
  const id = await orm.create("Book", {
    title: "Repair Me",
    slug: "repair-me",
    rating: 42,
  } as TypeInfoDataItem);

  const structuredPage = await structuredBackend.documents?.list?.({
    limit: 10,
  });
  const structuredSnapshot = structuredPage?.documents.find(
    (document) => document.docId === id,
  );

  await structuredBackend.write(
    id,
    {},
    {
      typeName: "Book",
      deleted: true,
      expectedVersion: structuredSnapshot?.version,
    },
  );
  await fullTextBackend.removeDocumentIndex(
    id,
    qualifyIndexField("Book", "title"),
  );

  const store = createHealthStore();
  const monitor = new TypeInfoORMHealthMonitor({
    orm,
    store,
    maxIndexDocumentsPerRun: 20,
    maxCanonicalItemsPerRun: 20,
    maxRepairsPerRun: 10,
  });

  const preview = await monitor.preview();
  const afterPreview = {
    text: await queryTextIds(fullTextBackend, "Book", "title", "Repair"),
    structured: await queryStructuredIds(
      structuredBackend,
      "Book",
      "rating",
      42,
    ),
  };

  const repair = await monitor.repair();
  const afterRepair = {
    text: await queryTextIds(fullTextBackend, "Book", "title", "Repair"),
    structured: await queryStructuredIds(
      structuredBackend,
      "Book",
      "rating",
      42,
    ),
  };
  const repeated = await monitor.repair();

  return {
    preview: {
      missingIndexFindingCount: preview.missingIndexFindingCount,
      reindexedItemCount: preview.reindexedItemCount,
    },
    afterPreview,
    repair: {
      missingIndexFindingCount: repair.missingIndexFindingCount,
      reindexedItemCount: repair.reindexedItemCount,
    },
    afterRepair,
    repeated: {
      missingIndexFindingCount: repeated.missingIndexFindingCount,
      reindexedItemCount: repeated.reindexedItemCount,
    },
  };
};

export const runHealthMissingIndexRequiresStrongReadScenario = async () => {
  let counter = 0;
  const baseDriver = new InMemoryDataItemDBDriver<Book, "id">({
    tableName: "WeakConsistencyBooks",
    uniquelyIdentifyingFieldName: "id",
    generateUniqueIdentifier: () => `weak-book-${++counter}`,
  });
  const weakDriver: DataItemDBDriver<Book, "id"> = {
    createItem: baseDriver.createItem,
    readItem: baseDriver.readItem,
    updateItem: baseDriver.updateItem,
    deleteItem: baseDriver.deleteItem,
    listItems: baseDriver.listItems,
  };
  const fullTextBackend = new FullTextMemoryBackend();
  const structuredBackend = new StructuredInMemoryBackend();
  const orm = createOrm(
    getBookTypeInfoV1(),
    { Book: weakDriver },
    fullTextBackend,
    structuredBackend,
  );
  const id = await orm.create("Book", {
    title: "Strong Read Required",
    slug: "strong-read-required",
    rating: 88,
  } as TypeInfoDataItem);

  const structuredPage = await structuredBackend.documents?.list?.({
    limit: 10,
  });
  const structuredSnapshot = structuredPage?.documents.find(
    (document) => document.docId === id,
  );
  await structuredBackend.write(
    id,
    {},
    {
      typeName: "Book",
      deleted: true,
      expectedVersion: structuredSnapshot?.version,
    },
  );
  await fullTextBackend.removeDocumentIndex(
    id,
    qualifyIndexField("Book", "title"),
  );

  const monitor = new TypeInfoORMHealthMonitor({
    orm,
    store: createHealthStore(),
    maxCanonicalItemsPerRun: 20,
    maxRepairsPerRun: 10,
  });
  const result = await monitor.repair();

  return {
    missingIndexFindingCount: result.missingIndexFindingCount,
    reindexedItemCount: result.reindexedItemCount,
    suspiciousCount: result.suspiciousCount,
    text: await queryTextIds(fullTextBackend, "Book", "title", "Strong"),
    structured: await queryStructuredIds(
      structuredBackend,
      "Book",
      "rating",
      88,
    ),
  };
};

export const runHealthCurrentIndexNeedsNoRepair = async () => {
  const driver = new InMemoryDataItemDBDriver<Book, "id">({
    tableName: "CurrentBooks",
    uniquelyIdentifyingFieldName: "id",
    generateUniqueIdentifier: () => "book",
  });
  const text = new FullTextMemoryBackend();
  const values = new StructuredInMemoryBackend();
  const old = getBookTypeInfoV1();
  const orm = createOrm(old, { Book: driver }, text, values);
  const id = await orm.create("Book", {
    title: "exact title",
    slug: "old",
    rating: 5,
  });
  const stored = await driver.readItem(id);
  const current = getBookTypeInfoV1();
  current.Book.fields!.slug.type = "number";
  current.Book.fields!.rating.readonly = true;
  const changed = createOrm(current, { Book: driver }, text, values);
  const monitor = new TypeInfoORMHealthMonitor({
    orm: changed,
    store: createHealthStore(),
  });
  const healthy = await monitor.repair();
  await text.removeExactPositions(
    "exact",
    qualifyIndexField("Book", "title"),
    id,
  );
  const before = await text.loadExactPositions(
    "exact",
    qualifyIndexField("Book", "title"),
    id,
  );
  const fixed = await monitor.repair();
  const after = await text.loadExactPositions(
    "exact",
    qualifyIndexField("Book", "title"),
    id,
  );
  current.Book.fields!.rating.type = "string";
  const incompatible = await new TypeInfoORMHealthMonitor({
    orm: createOrm(current, { Book: driver }, text, values),
    store: createHealthStore(),
  }).repair();
  return {
    noHealthyRewrite:
      healthy.reindexedItemCount === 0 &&
      healthy.missingIndexFindingCount === 0,
    postingRestored:
      !before && after?.[0] === 0 && fixed.reindexedItemCount === 1,
    incompatibleReported:
      incompatible.missingIndexFindingCount === 1 &&
      incompatible.reindexedItemCount === 0,
    canonicalUnchanged:
      JSON.stringify(stored) === JSON.stringify(await driver.readItem(id)),
  };
};

export const runHealthStatusPagingScenario = async () => {
  const store = createHealthStore();
  await store.createRecord({
    kind: "finding",
    status: "open",
    scope: "one",
  });
  await store.createRecord({
    kind: "stats",
    status: "complete",
    scope: "two",
  });
  await store.createRecord({
    kind: "finding",
    status: "confirmed",
    scope: "three",
  });

  const orm = createOrm(
    getBookTypeInfoV1(),
    {
      Book: new InMemoryDataItemDBDriver<Book, "id">({
        tableName: "StatusBooks",
        uniquelyIdentifyingFieldName: "id",
        generateUniqueIdentifier: () => "unused",
      }),
    },
    new FullTextMemoryBackend(),
    new StructuredInMemoryBackend(),
  );
  const monitor = new TypeInfoORMHealthMonitor({ orm, store });
  const first = await monitor.status({ itemsPerPage: 2 });
  const second = await monitor.status({
    itemsPerPage: 2,
    cursor: first.cursor,
  });

  return {
    first: {
      examinedRecordCount: first.examinedRecordCount,
      openFindingCount: first.openFindingCount,
      confirmedFindingCount: first.confirmedFindingCount,
      statsRecordCount: first.statsRecordCount,
      continuation: first.continuation,
    },
    second: {
      examinedRecordCount: second.examinedRecordCount,
      openFindingCount: second.openFindingCount,
      confirmedFindingCount: second.confirmedFindingCount,
      statsRecordCount: second.statsRecordCount,
      continuation: second.continuation,
    },
  };
};

export const runHealthFindingsFilterScenario = async () => {
  const store = createHealthStore();
  await store.createRecord({
    kind: "finding",
    status: "open",
    typeName: "Book",
    itemId: "book-1",
    scope: "orphanedIndex",
  });
  await store.createRecord({
    kind: "finding",
    status: "repaired",
    typeName: "Book",
    itemId: "book-2",
    scope: "orphanedIndex",
  });
  await store.createRecord({
    kind: "finding",
    status: "open",
    typeName: "Legacy",
    itemId: "legacy-1",
    scope: "removedTypeIndex",
  });

  const orm = createOrm(
    getBookTypeInfoV1(),
    {
      Book: new InMemoryDataItemDBDriver<Book, "id">({
        tableName: "FindingBooks",
        uniquelyIdentifyingFieldName: "id",
        generateUniqueIdentifier: () => "unused",
      }),
    },
    new FullTextMemoryBackend(),
    new StructuredInMemoryBackend(),
  );
  const monitor = new TypeInfoORMHealthMonitor({ orm, store });
  const page = await monitor.findings({
    itemsPerPage: 20,
    status: "open",
    typeName: "Book",
    scope: "orphanedIndex",
  });

  return {
    examinedRecordCount: page.examinedRecordCount,
    findingIds: page.findings.map((finding) => finding.id),
    findingTypeNames: page.findings.map((finding) => finding.typeName),
    continuation: page.continuation,
  };
};

export const runHealthFailedRunPersistenceScenario = async () => {
  const baseStore = createHealthStore();
  const store: HealthStore = {
    createRecord: baseStore.createRecord,
    putRecord: baseStore.putRecord,
    readRecord: baseStore.readRecord,
    updateRecord: baseStore.updateRecord,
    deleteRecord: baseStore.deleteRecord,
    listRecords: async () => {
      throw new Error("health test failure");
    },
  };
  const orm = createOrm(
    getBookTypeInfoV1(),
    {
      Book: new InMemoryDataItemDBDriver<Book, "id">({
        tableName: "FailedRunBooks",
        uniquelyIdentifyingFieldName: "id",
        generateUniqueIdentifier: () => "unused",
      }),
    },
    new FullTextMemoryBackend(),
    new StructuredInMemoryBackend(),
  );
  const monitor = new TypeInfoORMHealthMonitor({ orm, store });
  let errorMessage: string | undefined;

  try {
    await monitor.preview();
  } catch (error) {
    errorMessage = error instanceof Error ? error.message : String(error);
  }

  const page = await baseStore.listRecords({ itemsPerPage: 100 });
  const runRecords = page.records.filter((record) => record.kind === "run");

  return {
    errorMessage,
    failedRunCount: runRecords.filter((record) => record.status === "failed")
      .length,
    runningRunCount: runRecords.filter((record) => record.status === "running")
      .length,
  };
};

export const runHealthRandomProbeScenario = async () => {
  let counter = 0;
  const driver = new InMemoryDataItemDBDriver<Book, "id">({
    tableName: "ProbeBooks",
    uniquelyIdentifyingFieldName: "id",
    generateUniqueIdentifier: () =>
      `probe-${String(++counter).padStart(2, "0")}`,
  });
  const fullTextBackend = new FullTextMemoryBackend();
  const structuredBackend = new StructuredInMemoryBackend();
  const typeInfoMap = structuredClone(getBookTypeInfoV1());
  const titleField = typeInfoMap.Book.fields?.title;

  if (!titleField) {
    throw new Error("Book title TypeInfo field is required.");
  }

  delete titleField.tags;

  const orm = createOrm(
    typeInfoMap,
    { Book: driver },
    fullTextBackend,
    structuredBackend,
  );

  for (let index = 0; index < 8; index += 1) {
    const id = await orm.create("Book", {
      title: `Probe ${index}`,
      slug: `probe-${index}`,
      rating: index,
    } as TypeInfoDataItem);
    await driver.deleteItem(id);
  }

  const monitor = new TypeInfoORMHealthMonitor({
    orm,
    store: createHealthStore(),
    maxIndexDocumentsPerRun: 1,
    indexProbeCount: 1,
    maxProbeIndexDocumentsPerRun: 2,
    indexPageSize: 1,
    random: () => 0.75,
  });
  const result = await monitor.preview();

  return {
    continuation: result.continuation,
    structuredDocumentsProcessedCount: result.structuredDocumentsProcessedCount,
    textDocumentsProcessedCount: result.textDocumentsProcessedCount,
    examinedCount: result.examinedCount,
    orphanFindingCount: result.orphanFindingCount,
  };
};

/** Legacy untyped mirrors cannot authorize cleanup of typed document state. */
export const runHealthLegacyStructuredIdentityScenario = async () => {
  const driver = new InMemoryDataItemDBDriver<Book, "id">({
    tableName: "LegacyBooks",
    uniquelyIdentifyingFieldName: "id",
    generateUniqueIdentifier: () => "legacy-shared-id",
  });
  const values = new StructuredInMemoryBackend();
  const orm = createOrm(
    getBookTypeInfoV1(),
    { Book: driver },
    new FullTextMemoryBackend(),
    values,
  );
  const id = await orm.create("Book", {
    title: "Current",
    slug: "current",
    rating: 7,
  } as TypeInfoDataItem);
  const field = qualifyIndexField("Book", "rating");
  // Simulate an old untyped mirror with the same raw ID and version.
  await values.write(id, { [field]: 99 });
  const monitor = new TypeInfoORMHealthMonitor({
    orm,
    store: createHealthStore(),
    maxIndexDocumentsPerRun: 20,
    maxRepairsPerRun: 10,
  });
  const result = await monitor.repair();
  return {
    legacyReported: result.suspiciousCount > 0,
    typed: await values.documents?.get(id, "Book"),
    legacy: await values.documents?.get(id),
  };
};

/** A failed write must consume budget and let a later record make progress. */
export const runHealthFailedRepairProgress = async () => {
  let next = 0;
  const driver = new InMemoryDataItemDBDriver<Book, "id">({
    tableName: "FailedRepairBooks",
    uniquelyIdentifyingFieldName: "id",
    generateUniqueIdentifier: () => `book-${++next}`,
  });
  const values = new StructuredInMemoryBackend();
  const text = new FullTextMemoryBackend();
  const map = getBookTypeInfoV1();
  const baseline = createOrm(map, { Book: driver }, text, values);
  const first = await baseline.create("Book", {
    title: "first",
    slug: "first",
    rating: 1,
  });
  const second = await baseline.create("Book", {
    title: "second",
    slug: "second",
    rating: 2,
  });
  await baseline.removeItemIndexes("Book", await driver.readItem(first));
  await baseline.removeItemIndexes("Book", await driver.readItem(second));
  const store = createHealthStore();
  await store.putRecord("health:index-schema:candidate", {
    kind: "checkpoint",
    status: "running",
    data: { signature: "irrelevant" },
  });
  const monitor = () => {
    const orm = createOrm(map, { Book: driver }, text, values);
    const reindex = orm.reindexStoredItem;
    orm.reindexStoredItem = async (type, id, options) => {
      if (id === first) throw new Error("Injected repair failure");
      return reindex(type, id, options);
    };
    return new TypeInfoORMHealthMonitor({
      orm,
      store,
      maxRepairsPerRun: 1,
      maxCanonicalItemsPerRun: 10,
    });
  };
  const failed = await monitor().repair();
  const progress = await monitor().progress("apply");
  await monitor().preview();
  const previewIsolated =
    JSON.stringify(progress) ===
    JSON.stringify(await monitor().progress("apply"));
  const repaired = await monitor().repair();
  const later = await baseline.verifyStoredItemIndexesForMaintenance(
    "Book",
    second,
  );
  for (let tick = 0; tick < 20; tick++) {
    const current = await monitor().progress("apply");
    if (!current.continuation) break;
    await monitor().repair();
  }
  return {
    failureVisible:
      failed.reindexedItemCount === 0 && failed.suspiciousCount === 1,
    previewIsolated,
    resumed:
      failed.runId === repaired.runId && repaired.reindexedItemCount === 1,
    laterHealthy: later.issues.length === 0,
    sweepCompleted: !(await monitor().progress("apply")).continuation,
    originalStillPresent: (await driver.readItem(first)).rating === 1,
  };
};
