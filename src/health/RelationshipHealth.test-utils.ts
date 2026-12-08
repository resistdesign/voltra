import { ItemRelationshipInfoIdentifyingKeys } from "../common/ItemRelationshipInfoTypes";
import { TypeInfoORMService } from "../api/ORM/TypeInfoORMService";
import { getTypeInfoORMIndexingConfigFromTypeInfoMap } from "../api/ORM/getTypeInfoORMIndexingConfigFromTypeInfoMap";
import { InMemoryDataItemDBDriver } from "../api/ORM/drivers/InMemoryDataItemDBDriver";
import { InMemoryItemRelationshipDBDriver } from "../api/ORM/drivers/InMemoryItemRelationshipDBDriver";
import { StructuredInMemoryBackend } from "../api/ORM/drivers/InMemoryDataItemDBDriver/Indexing/StructuredInMemoryBackend";
import { InMemoryRelationalIndexStorage } from "../api/ORM/drivers/InMemoryDataItemDBDriver/Indexing/RelationalInMemoryBackend";
import { createRelationEdgesDdbDependencies } from "../api/ORM/drivers/DynamoDBDataItemDBDriver/Indexing/RelationalDdb";
import { InMemoryDynamoQueryClient } from "../api/ORM/drivers/DynamoDBDataItemDBDriver/Indexing/InMemoryDynamoQueryClient.test-utils";
import { createRelationalS3Storage } from "../api/ORM/drivers/S3FileItemDBDriver/Indexing/RelationalS3Backend";
import { InMemoryS3IndexObjectStore } from "../api/ORM/drivers/S3FileItemDBDriver/Indexing/S3IndexObjectStore.test-utils";
import {
  RelationalIndexBackend,
  relationAuthorityKey,
  type RelationalIndexStorage,
} from "../api/Indexing/rel/RelationalIndexBackend";
import { encodeRelationEntityId } from "../api/Indexing/rel/entityIdentity";
import type { TypeInfoMap } from "../common/TypeParsing/TypeInfo";
import type { HealthRecord } from "./Types";
import { DriverHealthStore } from "./DriverHealthStore";
import { TypeInfoORMHealthMonitor } from "./TypeInfoORMHealthMonitor";

const build = (storage: RelationalIndexStorage | undefined) => {
  const scalar = {
    type: "string" as const,
    array: false,
    readonly: false,
    optional: false,
  };
  const map: TypeInfoMap = {
    Source: {
      primaryField: "id",
      fields: {
        id: scalar,
        targets: {
          ...scalar,
          typeReference: "Target",
          array: true,
          optional: true,
        },
        one: { ...scalar, typeReference: "Target", optional: true },
      },
    },
    Target: { primaryField: "id", fields: { id: scalar } },
  };
  const drivers = Object.fromEntries(
    Object.keys(map).map((type) => [
      type,
      new InMemoryDataItemDBDriver<any, "id">({
        tableName: type,
        uniquelyIdentifyingFieldName: "id",
        generateUniqueIdentifier: (item) => item.id,
      }),
    ]),
  );
  const structured = new StructuredInMemoryBackend();
  const backend = storage ? new RelationalIndexBackend(storage) : undefined;
  const canonical = new InMemoryItemRelationshipDBDriver({
    tableName: "Relationships",
    uniquelyIdentifyingFieldName: ItemRelationshipInfoIdentifyingKeys.id,
  });
  const config = {
    typeInfoMap: map,
    getDriver: (name: string) => drivers[name],
    getRelationshipDriver: () => canonical,
    indexing: getTypeInfoORMIndexingConfigFromTypeInfoMap(map, {
      backend: { values: structured, valueWriter: structured },
      ...(backend
        ? {
            relations: {
              backend,
              relationNameFor: (type: string, field: string) =>
                JSON.stringify([type, field]),
            },
          }
        : {}),
    }),
  };
  const orm = () => new TypeInfoORMService(config);
  const health = new InMemoryDataItemDBDriver<HealthRecord, "id">({
    tableName: "Health",
    uniquelyIdentifyingFieldName: "id",
  });
  const store = new DriverHealthStore(health);
  const monitor = () =>
    new TypeInfoORMHealthMonitor({
      orm: orm(),
      store,
      indexPageSize: 1,
      maxIndexDocumentsPerRun: 2,
      maxCanonicalItemsPerRun: 2,
      maxRepairsPerRun: 1,
      maxSchemaItemsPerRun: 2,
      indexProbeCount: 0,
    });
  const relationship = {
    fromTypeName: "Source",
    fromTypeFieldName: "targets",
    fromTypePrimaryFieldValue: "s",
    toTypePrimaryFieldValue: "t",
  };
  return {
    map,
    drivers,
    structured,
    backend,
    canonical,
    config,
    orm,
    store,
    monitor,
    relationship,
  };
};

/** Actual Health monitor, fresh instances each bounded pass, all native adapters. */
export const runRelationshipHealth = async () => {
  const variants: RelationalIndexStorage[] = [
    new InMemoryRelationalIndexStorage(),
    createRelationEdgesDdbDependencies({
      client: new InMemoryDynamoQueryClient(),
      table: { tableName: "Relations" },
    }),
    createRelationalS3Storage(new InMemoryS3IndexObjectStore()),
  ];
  const results = [];
  for (const storage of variants) {
    const h = build(storage),
      orm = h.orm();
    await orm.create("Source", { id: "s" });
    await orm.create("Target", { id: "t" });
    await orm.create("Target", { id: "u" });
    await orm.createRelationship(h.relationship);
    const key = {
      from: encodeRelationEntityId("Source", "s"),
      to: encodeRelationEntityId("Target", "t"),
      relation: JSON.stringify(["Source", "targets"]),
    };
    const state = (await storage.get(relationAuthorityKey(key, false)))!;
    const incoming = (await storage.get({
      entityId: key.to,
      relation: key.relation,
      direction: "in",
      otherId: key.from,
    }))!;
    // Simulate durable missing counterpart without losing the authority.
    await storage.compareExchange(
      { ...incoming, active: false, version: incoming.version + 1 },
      incoming.version,
    );
    let previewFound = false,
      previewUnchanged = true;
    for (let i = 0; i < 20; i++) {
      const result = await h.monitor().preview();
      const findings = await h.store.listRecords({ itemsPerPage: 1000 });
      previewFound ||= findings.records.some(
        (r) =>
          r.scope === "relationshipIntegrity" &&
          (r.data?.issues as string[] | undefined)?.includes("inMirrorMissing"),
      );
      previewUnchanged &&=
        (await h.backend!.getIncoming(key.to, key.relation)).edges.length === 0;
      if (!result.continuation) break;
    }
    let passes = 0,
      repairs = 0;
    for (; passes < 30; passes++) {
      const result = await h.monitor().repair();
      repairs += result.repairedCount;
      if (!result.continuation) break;
    }
    const healed =
      (await h.backend!.getIncoming(key.to, key.relation)).edges.length === 1;
    // Canonical deletion performed outside ORM cannot make a surviving edge readable.
    await h.drivers.Target.deleteItem("t");
    const hidden =
      (
        await orm.listRelationships({
          relationshipItemOrigin: {
            fromTypeName: "Source",
            fromTypeFieldName: "targets",
            fromTypePrimaryFieldValue: "s",
          },
        })
      ).items.length === 0;
    for (let i = 0; i < 30; i++) {
      const result = await h.monitor().repair();
      if (!result.continuation) break;
    }
    const orphanInvalidated = !(await h.backend!.hasEdge(key));
    // Normal source/target deletion cleans incoming as well as outgoing paths.
    await orm.createRelationship({
      ...h.relationship,
      toTypePrimaryFieldValue: "u",
    });
    const targetKey = { ...key, to: encodeRelationEntityId("Target", "u") };
    await orm.delete("Target", "u");
    const endpointCleanup = !(await h.backend!.hasEdge(targetKey));
    const staleObservationProtected =
      !(await h.backend!.invalidateRecord(state));
    // Empty/malformed endpoint identities are rejected against their schema.
    let missingCreateRejected = false;
    try {
      await orm.createRelationship({
        ...h.relationship,
        toTypePrimaryFieldValue: "missing",
      });
    } catch {
      missingCreateRejected = true;
    }
    const records = await h.store.listRecords({ itemsPerPage: 1000 });
    results.push({
      previewFound,
      previewUnchanged,
      healed,
      resumes: passes > 0 && passes < 30,
      repairRecorded:
        repairs >= 1 &&
        records.records.some(
          (r) => r.operation === "relationshipIntegrityRepair",
        ),
      hidden,
      orphanInvalidated,
      endpointCleanup,
      staleObservationProtected,
      missingCreateRejected,
    });
  }
  return {
    memory: results[0],
    dynamoEqual: JSON.stringify(results[0]) === JSON.stringify(results[1]),
    s3Equal: JSON.stringify(results[0]) === JSON.stringify(results[2]),
  };
};

/** Canonical collection authority uses native seek and guarded snapshot cleanup too. */
export const runCanonicalRelationshipHealth = async () => {
  const h = build(undefined),
    orm = h.orm();
  await orm.create("Source", { id: "s" });
  await orm.create("Target", { id: "t" });
  await orm.create("Target", { id: "u" });
  await Promise.all([
    orm.createRelationship({ ...h.relationship, fromTypeFieldName: "one" }),
    orm.createRelationship({
      ...h.relationship,
      fromTypeFieldName: "one",
      toTypePrimaryFieldValue: "u",
    }),
  ]);
  const origin = {
    fromTypeName: "Source",
    fromTypeFieldName: "one",
    fromTypePrimaryFieldValue: "s",
  };
  const page = await orm.listRelationships({ relationshipItemOrigin: origin });
  const single = page.items.length === 1;
  const target = page.items[0].toTypePrimaryFieldValue;
  await h.drivers.Target.deleteItem(target);
  let repaired = false;
  for (let i = 0; i < 30; i++) {
    const result = await h.monitor().repair();
    repaired ||= result.repairedCount > 0;
    if (!result.continuation) break;
  }
  const remaining = await h.canonical.listItemsByIdentity({ limit: 100 });
  return { single, repaired, removed: remaining.items.length === 0 };
};

/** Schema drift, ambiguous mirrors, and strong-evidence requirements use the same Health cycle. */
export const runRelationshipSchemaAndAmbiguity = async () => {
  const h = build(new InMemoryRelationalIndexStorage()),
    orm = h.orm();
  await orm.create("Source", { id: "s" });
  await orm.create("Target", { id: "t" });
  await orm.createRelationship(h.relationship);
  for (let i = 0; i < 20; i++) {
    const result = await h.monitor().preview();
    if (!result.continuation) break;
  }
  const key = {
    from: encodeRelationEntityId("Source", "s"),
    to: encodeRelationEntityId("Target", "t"),
    relation: JSON.stringify(["Source", "targets"]),
  };
  delete h.map.Source.fields!.targets;
  let schemaRepaired = false;
  for (let i = 0; i < 40; i++) {
    const result = await h.monitor().repair();
    schemaRepaired ||= result.repairedCount > 0;
    if (!result.continuation && !(await h.backend!.hasEdge(key))) break;
  }
  const removedFieldInvalidated =
    schemaRepaired && !(await h.backend!.hasEdge(key));
  // A current valid schema with surviving mirror but no independent authority stays ambiguous.
  const orphan = {
    entityId: key.from,
    relation: JSON.stringify(["Source", "one"]),
    direction: "out" as const,
    otherId: key.to,
    from: key.from,
    to: key.to,
    single: true,
    version: 1,
    authorityVersion: 1,
    active: true,
  };
  await h.backend!.storage.compareExchange(orphan);
  const inspected = await orm.inspectRelationshipIndexRecord(
    { kind: "native", record: orphan },
    { repair: true },
  );
  const ambiguityReported =
    inspected.issues.includes("ambiguousAuthorityMissing") &&
    !inspected.repaired &&
    !(await h.backend!.hasEdge({ ...key, relation: orphan.relation }));
  // No strong canonical capability means no destructive endpoint repair.
  const noStrong = {
    ...h.drivers.Target,
    readItemStronglyConsistent: undefined,
  };
  const weak = new TypeInfoORMService({
    ...h.config,
    getDriver: (name) => (name === "Target" ? noStrong : h.drivers[name]),
  });
  const record = (await h.backend!.storage.get(
    relationAuthorityKey(key, false),
  ))!;
  await h.drivers.Target.deleteItem("t");
  // Reuse a newly valid definition/edge so the failure concerns canonical strength, not removed schema.
  await h.backend!.putEdge(
    { key: { ...key, relation: orphan.relation } },
    { single: true },
  );
  const active = (await h.backend!.storage.get(
    relationAuthorityKey({ ...key, relation: orphan.relation }, true),
  ))!;
  const weakResult = await weak.inspectRelationshipIndexRecord(
    { kind: "native", record: active },
    { repair: true },
  );
  return {
    removedFieldInvalidated,
    ambiguityReported,
    weakReadNoDelete:
      !weakResult.strong &&
      !weakResult.repaired &&
      (await h.backend!.hasEdge({ ...key, relation: orphan.relation })),
  };
};

/** Retyped fields cannot cross-match an endpoint of another type with the same raw ID. */
export const runRelationshipTypeDrift = async () => {
  const results = [];
  for (const storage of [undefined, new InMemoryRelationalIndexStorage()]) {
    const h = build(storage),
      orm = h.orm();
    await orm.create("Source", { id: "s" });
    await orm.create("Target", { id: "t" });
    await orm.createRelationship(h.relationship);
    h.map.Other = {
      primaryField: "id",
      fields: {
        id: { type: "string", array: false, readonly: false, optional: false },
      },
    };
    h.drivers.Other = new InMemoryDataItemDBDriver<any, "id">({
      tableName: "Other",
      uniquelyIdentifyingFieldName: "id",
      generateUniqueIdentifier: (item) => item.id,
    });
    await orm.create("Other", { id: "t" });
    h.map.Source.fields!.targets.typeReference = "Other";
    const origin = {
      fromTypeName: "Source",
      fromTypeFieldName: "targets",
      fromTypePrimaryFieldValue: "s",
    };
    const before = (
      await orm.listRelationships({ relationshipItemOrigin: origin })
    ).items;
    await orm.createRelationship(h.relationship);
    const after = (
      await orm.listRelationships({ relationshipItemOrigin: origin })
    ).items;
    results.push(
      before.length === 0 &&
        after.length === 1 &&
        after[0].toTypePrimaryFieldValue === "t",
    );
  }
  return { canonical: results[0], native: results[1] };
};

/** The ORM-bound candidate source enforces schema access and preserves numeric zero identities. */
export const runRelationshipSourceBoundary = async () => {
  const { createRelationshipCandidateSource } =
    await import("../api/ORM/TypeInfoORMService/relationshipMaintenance");
  const { QueryExecutionBudget } =
    await import("../api/Indexing/query/QueryExecutionBudget");
  const { DEFAULT_INDEX_SEARCH_LIMITS } =
    await import("../api/Indexing/query/Types");
  const h = build(new InMemoryRelationalIndexStorage()),
    orm = h.orm();
  h.map.Source.fields!.id.type = "number";
  h.map.Target.fields!.id.type = "number";
  await orm.create("Source", { id: 0 });
  await orm.create("Target", { id: 0 });
  await orm.create("Target", { id: 1 });
  await orm.createRelationship({
    ...h.relationship,
    fromTypePrimaryFieldValue: 0,
    toTypePrimaryFieldValue: 0,
  });
  const context = {
    config: h.config,
    api: orm,
    operationObservers: new Set<
      import("../api/ORM/TypeInfoORMService/Types").TypeInfoORMOperationObserver
    >(),
  };
  const source = () =>
    createRelationshipCandidateSource(context, {
      fromTypeName: "Source",
      fieldName: "targets",
      direction: "out",
      entityId: 0,
    });
  const page = await source().read(
    { limit: 2 },
    new QueryExecutionBudget(DEFAULT_INDEX_SEARCH_LIMITS),
  );
  const members = await source().contains!(
    [0, "0", 1],
    new QueryExecutionBudget(DEFAULT_INDEX_SEARCH_LIMITS),
  );
  const typedZero =
    page.candidates.length === 1 &&
    page.candidates[0].id === 0 &&
    members.length === 1 &&
    members[0].id === 0;
  h.map.Source.fields!.targets.tags = { deniedOperations: { READ: true } };
  let denied = false;
  try {
    source();
  } catch {
    denied = true;
  }
  h.map.Source.fields!.targets.tags = {};
  await h.drivers.Target.deleteItem(0);
  const hidden =
    (
      await source().contains!(
        [0],
        new QueryExecutionBudget(DEFAULT_INDEX_SEARCH_LIMITS),
      )
    ).length === 0;
  const backend = h.backend!;
  const key = {
    from: "external-source",
    to: "external-target",
    relation: "external-graph",
  };
  await backend.putEdge({ key });
  const record = (await backend.storage.get(relationAuthorityKey(key, false)))!;
  const unrelated = await orm.inspectRelationshipIndexRecord(
    { kind: "native", record },
    {
      repair: true,
      allowSchemaRepair: true,
      previousDescriptors: orm.getIndexMaintenanceTypeDescriptors(),
    },
  );
  const unscopedPreserved =
    unrelated.issues.includes("unscopedRelationship") &&
    !unrelated.repaired &&
    (await backend.hasEdge(key));
  return { typedZero, denied, hidden, unscopedPreserved };
};

/** Canonical relationship collections also scale by native typed-ID seek, with emitted-only public positions. */
export const runCanonicalRelationshipSeek = async () => {
  const h = build(undefined),
    orm = h.orm();
  h.config.indexing.limits = {
    sourcePageSize: 16,
    maxSortCandidates: 2,
    maxBackendPages: 128,
    maxCandidates: 128,
  };
  await orm.create("Source", { id: "s" });
  await orm.create("Source", { id: "other" });
  const { compareDocId } = await import("../api/Indexing/docId");
  const expected = [
    "%",
    "#",
    '"',
    "\\",
    "a",
    "aa",
    "😀",
    ...Array.from(
      { length: 1000 },
      (_, i) => `target-${String(i).padStart(4, "0")}`,
    ),
  ].sort(compareDocId);
  for (const id of expected) {
    await orm.create("Target", { id });
    await orm.createRelationship({
      ...h.relationship,
      toTypePrimaryFieldValue: id,
    });
  }
  let reads = 0,
    maxReads = 0;
  const native = h.canonical.listItemsByIdentity;
  h.canonical.listItemsByIdentity = async (options) => {
    reads++;
    return native(options);
  };
  h.canonical.listItems = async () => {
    throw new Error("Canonical relationship source enumerated the domain");
  };
  const origin = {
    fromTypeName: "Source",
    fromTypeFieldName: "targets",
    fromTypePrimaryFieldValue: "s",
  };
  const seen: (string | number)[] = [];
  let cursor: string | undefined,
    positionOnly = true;
  do {
    const before = reads;
    const page = await h.orm().listRelationships({
      relationshipItemOrigin: origin,
      itemsPerPage: 7,
      cursor,
    });
    seen.push(...page.items.map((row) => row.toTypePrimaryFieldValue));
    cursor = page.cursor;
    maxReads = Math.max(maxReads, reads - before);
    if (cursor) {
      const token = JSON.parse(cursor);
      positionOnly &&=
        Object.keys(token).sort().join() === "after,query,version" &&
        token.version === 3 &&
        Object.keys(token.after).sort().join() === "id,order" &&
        token.after.id === page.items.at(-1)?.toTypePrimaryFieldValue;
    }
  } while (cursor);
  const first = await orm.listRelationships({
    relationshipItemOrigin: origin,
    itemsPerPage: 1,
  });
  await orm.delete("Target", first.items[0].toTypePrimaryFieldValue);
  const next = await h.orm().listRelationships({
    relationshipItemOrigin: origin,
    itemsPerPage: 1,
    cursor: first.cursor,
  });
  let scopeRejected = false;
  try {
    await orm.listRelationships({
      relationshipItemOrigin: { ...origin, fromTypePrimaryFieldValue: "other" },
      itemsPerPage: 1,
      cursor: first.cursor,
    });
  } catch {
    scopeRejected = true;
  }
  return {
    exact: JSON.stringify(seen) === JSON.stringify(expected),
    unique: new Set(seen).size,
    bounded: maxReads <= 2,
    positionOnly,
    deletedBoundaryResumes:
      next.items[0]?.toTypePrimaryFieldValue === expected[1],
    scopeRejected,
  };
};

/** Endpoint deletion during create is surfaced, and schema-identity drift cannot bypass confirmation. */
export const runRelationshipMutationEvidence = async () => {
  const results = [];
  for (const storage of [undefined, new InMemoryRelationalIndexStorage()]) {
    const h = build(storage),
      orm = h.orm();
    await orm.create("Source", { id: "s" });
    await orm.create("Target", { id: "t" });
    const read = h.drivers.Target.readItemStronglyConsistent;
    let removed = false;
    h.drivers.Target.readItemStronglyConsistent = async (id) => {
      const item = await read(id);
      if (!removed) {
        removed = true;
        await h.drivers.Target.deleteItem(id);
      }
      return item;
    };
    let rejected = false;
    try {
      await orm.createRelationship(h.relationship);
    } catch {
      rejected = true;
    }
    const hidden =
      (
        await orm.listRelationships({
          relationshipItemOrigin: {
            fromTypeName: "Source",
            fromTypeFieldName: "targets",
            fromTypePrimaryFieldValue: "s",
          },
        })
      ).items.length === 0;
    results.push(rejected && hidden);
  }
  const h = build(new InMemoryRelationalIndexStorage()),
    orm = h.orm();
  await orm.create("Source", { id: "s" });
  await orm.create("Target", { id: "t" });
  await orm.createRelationship(h.relationship);
  const key = {
    from: encodeRelationEntityId("Source", "s"),
    to: encodeRelationEntityId("Target", "t"),
    relation: JSON.stringify(["Source", "targets"]),
  };
  const record = (await h.backend!.storage.get(
    relationAuthorityKey(key, false),
  ))!;
  h.map.Target.fields!.id.type = "number";
  const preview = await orm.inspectRelationshipIndexRecord(
    { kind: "native", record },
    { repair: true, allowSchemaRepair: false },
  );
  const schemaWaits =
    preview.issues.includes("relationshipSchemaDrift") &&
    !preview.repaired &&
    (await h.backend!.hasEdge(key));
  const canonical = build(undefined);
  await canonical.orm().create("Source", { id: "s" });
  await canonical.orm().create("Target", { id: "t" });
  await canonical.canonical.updateItem("wrong-slot", {
    ...canonical.relationship,
    id: "wrong-slot",
    toTypeName: "Target",
    multiple: true,
  } as import("../common/ItemRelationshipInfoTypes").ItemRelationshipInfo);
  const snapshot = (await canonical.canonical.readItem(
    "wrong-slot",
  )) as import("../common/ItemRelationshipInfoTypes").ItemRelationshipInfo;
  const identity = await canonical
    .orm()
    .inspectRelationshipIndexRecord(
      {
        kind: "canonical",
        fromTypeName: "Source",
        fieldName: "targets",
        item: snapshot,
      },
      { repair: true, allowSchemaRepair: true },
    );
  const identityDriftReported =
    identity.issues.includes("ambiguousCanonicalIdentity") &&
    !identity.repaired;
  return {
    canonicalCreateRace: results[0],
    nativeCreateRace: results[1],
    schemaWaits,
    identityDriftReported,
  };
};
