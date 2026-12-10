import { TypeInfoORMService } from "../../TypeInfoORMService";
import { getTypeInfoORMIndexingConfigFromTypeInfoMap } from "../../getTypeInfoORMIndexingConfigFromTypeInfoMap";
import { createRelationshipCandidateSource } from "../../TypeInfoORMService/relationshipMaintenance";
import { InMemoryDataItemDBDriver } from "../InMemoryDataItemDBDriver";
import { InMemoryItemRelationshipDBDriver } from "../InMemoryItemRelationshipDBDriver";
import { StructuredInMemoryBackend } from "../InMemoryDataItemDBDriver/Indexing/StructuredInMemoryBackend";
import { InMemoryRelationalIndexStorage } from "../InMemoryDataItemDBDriver/Indexing/RelationalInMemoryBackend";
import {
  createRelationEdgesDdbDependencies,
  buildRelationEdgeDdbKey,
} from "../DynamoDBDataItemDBDriver/Indexing/RelationalDdb";
import { InMemoryDynamoQueryClient } from "../DynamoDBDataItemDBDriver/Indexing/InMemoryDynamoQueryClient.test-utils";
import { createRelationalS3Storage } from "../S3FileItemDBDriver/Indexing/RelationalS3Backend";
import { S3IndexRecordStore } from "../S3FileItemDBDriver/Indexing/S3IndexRecordStore";
import { InMemoryS3IndexObjectStore } from "../S3FileItemDBDriver/Indexing/S3IndexObjectStore.test-utils";
import {
  RelationalIndexBackend,
  relationAuthorityKey,
  relationLocatorKey,
  type RelationalIndexStorage,
  type RelationalStorageKey,
  type RelationalStorageRecord,
} from "../../../Indexing/rel/RelationalIndexBackend";
import {
  canonicalRelationName,
  relationalPartitionRelation,
} from "../../../Indexing/rel/relationIdentity";
import { encodeRelationEntityId } from "../../../Indexing/rel/entityIdentity";
import {
  buildIndexDocumentSortKey,
  buildIndexScalarKey,
  INDEX_ITEM_KINDS,
} from "../../../Indexing/IndexTable";
import { QueryExecutionContext } from "../../../Indexing/query/QueryExecutionContext";
import { searchIndex } from "../../../Indexing/query/SearchIndex";
import { qualifyIndexField } from "../../../Indexing/fieldQualification";
import { DriverHealthStore } from "../../../../health/DriverHealthStore";
import { TypeInfoORMHealthMonitor } from "../../../../health/TypeInfoORMHealthMonitor";
import type { HealthRecord } from "../../../../health/Types";
import type { TypeInfoMap } from "../../../../common/TypeParsing/TypeInfo";
import type { TypeInfoORMOperationObserver } from "../../TypeInfoORMService/Types";
import {
  ItemRelationshipInfoIdentifyingKeys,
  type BaseItemRelationshipInfo,
} from "../../../../common/ItemRelationshipInfoTypes";

const kinds = ["memory", "dynamo", "s3"] as const;
type Kind = (typeof kinds)[number] | "canonical";
const scalar = (type: "string" | "number" = "string") => ({
  type,
  array: false,
  readonly: false,
  optional: false,
});
const reference = (typeReference: string, array = false) => ({
  ...scalar(),
  typeReference,
  array,
  optional: true,
});
const makeFixture = (kind: Kind) => {
  const metrics = { reads: 0, writes: 0, queries: 0, rows: 0 };
  let cleanupOnly = false;
  const memory = new InMemoryRelationalIndexStorage(),
    client = new InMemoryDynamoQueryClient(),
    store = new InMemoryS3IndexObjectStore();
  for (const name of [
    "getItem",
    "batchGetItem",
    "query",
    "putItem",
    "batchWriteItem",
  ] as const) {
    const original = client[name].bind(client) as (input: any) => Promise<any>;
    (client as any)[name] = async (input: any) => {
      if (name === "query") {
        metrics.queries++;
        if (cleanupOnly && input.IndexName)
          throw new Error("Cleanup used a global GSI");
      }
      if (name === "putItem" || name === "batchWriteItem") metrics.writes++;
      else metrics.reads++;
      const result = await original(input);
      if (name === "query") metrics.rows += (result.Items ?? []).length;
      return result;
    };
  }
  const get = store.get.bind(store),
    put = store.put.bind(store),
    list = store.list.bind(store),
    remove = store.delete.bind(store);
  store.get = async <T>(key: string) => {
    metrics.reads++;
    return get<T>(key);
  };
  store.put = async (...args) => {
    metrics.writes++;
    return put(...args);
  };
  store.delete = async (key) => {
    metrics.writes++;
    return remove(key);
  };
  store.list = async (prefix, options) => {
    metrics.reads++;
    metrics.queries++;
    if (cleanupOnly && prefix === "relational-edge/asc/")
      throw new Error("Cleanup enumerated the S3 family");
    const page = await list(prefix, options);
    metrics.rows += page.keys.length;
    return page;
  };
  const raw: RelationalIndexStorage =
    kind === "dynamo"
      ? createRelationEdgesDdbDependencies({
          client,
          table: { tableName: "Endpoint" },
        })
      : kind === "s3"
        ? createRelationalS3Storage(store)
        : memory;
  const storage: RelationalIndexStorage = {
    get: async (key) => {
      if (kind === "memory") metrics.reads++;
      return raw.get(key);
    },
    ...(raw.getMany ? { getMany: raw.getMany.bind(raw) } : {}),
    compareExchange: async (row, version, authorityVersion) => {
      if (kind === "memory") metrics.writes++;
      return raw.compareExchange(row, version, authorityVersion);
    },
    query: async (query) => {
      if (cleanupOnly && !["state", "locator"].includes(query.direction))
        throw new Error("Cleanup queried a derived mirror");
      const page = await raw.query(query);
      if (kind === "memory") {
        metrics.reads++;
        metrics.queries++;
        metrics.rows += page.records.length;
      }
      return page;
    },
    list: async (options) => {
      if (cleanupOnly)
        throw new Error("Cleanup enumerated relationship records");
      return raw.list(options);
    },
  };
  const backend = new RelationalIndexBackend(storage),
    values = new StructuredInMemoryBackend();
  const map: TypeInfoMap = {
    Contact: {
      primaryField: "id",
      fields: {
        id: scalar(),
        manager: reference("Contact"),
        mentors: reference("Contact", true),
        cars: reference("Car", true),
        numeric: reference("Numeric", true),
        "odd.field": reference("Contact", true),
      },
    },
    Contractor: {
      primaryField: "id",
      fields: {
        id: scalar(),
        manager: reference("Contact"),
        cars: reference("Car", true),
      },
    },
    Car: {
      primaryField: "id",
      fields: {
        id: scalar(),
        label: {
          ...scalar(),
          optional: true,
          tags: { indexed: { exact: true } },
        },
        owner: reference("Contact"),
      },
    },
    Numeric: { primaryField: "id", fields: { id: scalar("number") } },
    "Qualified.Type/é": {
      primaryField: "id",
      fields: { id: scalar(), "field.name#": reference("Contact", true) },
    },
  };
  const drivers = Object.fromEntries(
    Object.keys(map).map((name) => [
      name,
      new InMemoryDataItemDBDriver<any, "id">({
        tableName: name,
        uniquelyIdentifyingFieldName: "id",
        generateUniqueIdentifier: (item) => item.id,
      }),
    ]),
  );
  const canonical = new InMemoryItemRelationshipDBDriver({
    tableName: "Relationships",
    uniquelyIdentifyingFieldName: ItemRelationshipInfoIdentifyingKeys.id,
  });
  const config = {
    typeInfoMap: map,
    getDriver: (name: string) => drivers[name],
    getRelationshipDriver: () => canonical,
    indexing: getTypeInfoORMIndexingConfigFromTypeInfoMap(map, {
      backend: { values, valueWriter: values },
      ...(kind === "canonical" ? {} : { relations: { backend } }),
    }),
  };
  const orm = () => new TypeInfoORMService(config);
  const context = () => ({
    config,
    api: orm(),
    operationObservers: new Set<TypeInfoORMOperationObserver>(),
  });
  const healthStore = new DriverHealthStore(
    new InMemoryDataItemDBDriver<HealthRecord, "id">({
      tableName: "Health",
      uniquelyIdentifyingFieldName: "id",
    }),
  );
  const monitor = () =>
    new TypeInfoORMHealthMonitor({
      orm: orm(),
      store: healthStore,
      indexPageSize: 8,
      maxIndexDocumentsPerRun: 32,
      maxCanonicalItemsPerRun: 64,
      maxRepairsPerRun: 16,
      indexProbeCount: 0,
    });
  const drainHealth = async (apply = true) => {
    for (let i = 0; i < 150; i++) {
      const result = await (apply ? monitor().repair() : monitor().preview());
      if (!result.continuation) return;
    }
    throw new Error("Health did not finish bounded cycle");
  };
  const erase = async (key: RelationalStorageKey) => {
    if (kind === "memory") {
      memory.records.delete(
        JSON.stringify([
          key.entityId,
          key.relation,
          key.direction,
          key.otherId,
        ]),
      );
      (memory as any).partitions
        .get((memory as any).partition(key))
        ?.delete(key.otherId);
    } else if (kind === "dynamo")
      await client.batchWriteItem({
        RequestItems: {
          Endpoint: [
            {
              DeleteRequest: {
                Key: buildRelationEdgeDdbKey(
                  key.entityId,
                  key.relation,
                  key.direction,
                  key.otherId,
                ),
              },
            },
          ],
        },
      });
    else if (kind === "s3")
      await new S3IndexRecordStore(store).delete("relational-edge", {
        pk: buildIndexScalarKey(
          INDEX_ITEM_KINDS.relationshipEdge,
          "entity",
          key.entityId,
          relationalPartitionRelation(key.direction, key.relation),
          key.direction,
        ),
        sk: buildIndexDocumentSortKey(key.otherId),
      });
  };
  return {
    client,
    store,
    kind,
    map,
    drivers,
    canonical,
    config,
    orm,
    context,
    backend,
    storage,
    values,
    healthStore,
    monitor,
    drainHealth,
    erase,
    metrics,
    reset: () =>
      Object.assign(metrics, { reads: 0, writes: 0, queries: 0, rows: 0 }),
    cleanupOnly: (value: boolean) => {
      cleanupOnly = value;
    },
  };
};
const rel = (
  fromTypeName: string,
  fromTypePrimaryFieldValue: string | number,
  fromTypeFieldName: string,
  toTypePrimaryFieldValue: string | number,
): BaseItemRelationshipInfo => ({
  fromTypeName,
  fromTypePrimaryFieldValue,
  fromTypeFieldName,
  toTypePrimaryFieldValue,
});
const edge = (r: BaseItemRelationshipInfo, toTypeName: string) => ({
  from: encodeRelationEntityId(r.fromTypeName, r.fromTypePrimaryFieldValue),
  to: encodeRelationEntityId(toTypeName, r.toTypePrimaryFieldValue),
  relation: canonicalRelationName(r.fromTypeName, r.fromTypeFieldName),
});
const mirror = (
  key: ReturnType<typeof edge>,
  direction: "out" | "in",
): RelationalStorageKey => ({
  entityId: direction === "out" ? key.from : key.to,
  relation: key.relation,
  direction,
  otherId: direction === "out" ? key.to : key.from,
});
const reject = async (fn: () => Promise<unknown>) => {
  try {
    await fn();
    return false;
  } catch {
    return true;
  }
};

/** Distinct canonical definitions, exact inverse sets, wrong-artifact rejection and typed/scoped pagination. */
export const runCanonicalDefinitionIsolation = async () => {
  const results = [];
  for (const kind of kinds) {
    const f = makeFixture(kind),
      orm = f.orm();
    for (const type of ["Contact", "Contractor"])
      for (const id of ["same", "other", "target"])
        await orm.create(type, { id });
    await orm.create("Numeric", { id: 0 });
    await orm.create("Qualified.Type/é", { id: "same" });
    const relations = [
      rel("Contact", "same", "manager", "target"),
      rel("Contact", "other", "manager", "target"),
      rel("Contractor", "same", "manager", "target"),
      rel("Contact", "same", "odd.field", "target"),
      rel("Qualified.Type/é", "same", "field.name#", "target"),
    ];
    for (const r of relations) await orm.createRelationship(r);
    await orm.createRelationship(rel("Contact", "same", "numeric", 0));
    const expected = ["other", "same"],
      seen: (string | number)[] = [];
    let cursor: string | undefined, firstCursor: string | undefined;
    do {
      const source = createRelationshipCandidateSource(f.context(), {
        fromTypeName: "Contact",
        fieldName: "manager",
        direction: "in",
        entityId: "target",
      });
      const page = await searchIndex(
        f.config.indexing.backend,
        { type: "all" },
        {
          typeName: "Contact",
          allItems: source,
          limit: 1,
          cursor,
          verifyCandidates: async (ids) => ids.map((id) => ({ id, order: [] })),
        },
      );
      seen.push(...page.candidateIds);
      cursor = page.cursor;
      firstCursor ??= cursor;
    } while (cursor);
    const incoming = createRelationshipCandidateSource(f.context(), {
      fromTypeName: "Contractor",
      fieldName: "manager",
      direction: "in",
      entityId: "target",
    });
    const subset = await incoming.contains!(
      ["same", "other"],
      new QueryExecutionContext(),
    );
    const wrongScope =
      !!firstCursor &&
      (await reject(() =>
        searchIndex(
          f.config.indexing.backend,
          { type: "all" },
          {
            typeName: "Contractor",
            allItems: incoming,
            limit: 1,
            cursor: firstCursor,
            verifyCandidates: async (ids) =>
              ids.map((id) => ({ id, order: [] })),
          },
        ),
      ));
    const original = f.backend.getIncoming.bind(f.backend);
    f.backend.getIncoming = async () => ({
      edges: [
        {
          key: {
            ...edge(relations[2], "Contact"),
            relation: canonicalRelationName("Contact", "manager"),
          },
        },
      ],
      evaluatedCount: 1,
      readCount: 1,
    });
    const damaged = await createRelationshipCandidateSource(f.context(), {
      fromTypeName: "Contact",
      fieldName: "manager",
      direction: "in",
      entityId: "target",
    }).read({ limit: 4 }, new QueryExecutionContext());
    f.backend.getIncoming = original;
    f.map.Contact.fields!.manager.tags = { deniedOperations: { READ: true } };
    let denied = false;
    try {
      createRelationshipCandidateSource(f.context(), {
        fromTypeName: "Contact",
        fieldName: "manager",
        direction: "in",
        entityId: "target",
      });
    } catch {
      denied = true;
    }
    results.push({
      ordinary:
        canonicalRelationName("Contact", "manager") === "Contact.manager",
      collisionSafe:
        canonicalRelationName("A.B", "C") !== canonicalRelationName("A", "B.C"),
      qualified:
        canonicalRelationName("Qualified.Type/é", "field.name#") ===
        "Qualified%2EType%2F%C3%A9.field%2Ename%23",
      inverseExact: JSON.stringify(seen) === JSON.stringify(expected),
      subsetExact: subset.length === 1 && subset[0].id === "same",
      wrongScope,
      damagedRejected: damaged.candidates.length === 0,
      denied,
      numeric:
        (
          await f.orm().listRelationships({
            relationshipItemOrigin: {
              fromTypeName: "Contact",
              fromTypeFieldName: "numeric",
              fromTypePrimaryFieldValue: "same",
            },
          })
        ).items[0]?.toTypePrimaryFieldValue === 0,
    });
  }
  return {
    memory: results[0],
    dynamoEqual: JSON.stringify(results[0]) === JSON.stringify(results[1]),
    s3Equal: JSON.stringify(results[0]) === JSON.stringify(results[2]),
  };
};

/** Mirror damage cannot hide authority from actual ORM deletion, sequential ID reuse or a later Health repair. */
export const runEndpointDeleteReuse = async () => {
  const results = [];
  for (const kind of kinds) {
    const f = makeFixture(kind),
      orm = f.orm();
    for (const type of ["Contact", "Contractor"])
      for (const id of ["a", "b"]) await orm.create(type, { id });
    await orm.create("Car", { id: "c", label: "old" });
    const cars = [
      rel("Contact", "a", "cars", "c"),
      rel("Contact", "b", "cars", "c"),
      rel("Contractor", "a", "cars", "c"),
    ];
    const manager = rel("Contact", "a", "manager", "b"),
      unrelated = rel("Contractor", "a", "manager", "b"),
      self = rel("Contact", "a", "mentors", "a");
    for (const r of [...cars, manager, unrelated, self])
      await orm.createRelationship(r);
    await f.erase(mirror(edge(cars[0], "Car"), "in"));
    await f.erase(mirror(edge(cars[1], "Car"), "out"));
    for (const d of ["out", "in"] as const)
      await f.erase(mirror(edge(cars[2], "Car"), d));
    delete f.map.Contact.fields!.cars; // No current-definition walk may be needed for discovery.
    f.cleanupOnly(true);
    const deleted = await f.orm().delete("Car", "c");
    f.cleanupOnly(false);
    await orm.create("Car", { id: "c", label: "new" });
    const carKeys = cars.map((r) => edge(r, "Car"));
    const gone = (await f.backend.hasEdges(carKeys)).every((value) => !value);
    await f.drainHealth();
    const notRepaired = (await f.backend.hasEdges(carKeys)).every(
      (value) => !value,
    );
    await f.erase(mirror(edge(manager, "Contact"), "out"));
    for (const d of ["out", "in"] as const)
      await f.erase(mirror(edge(self, "Contact"), d));
    f.cleanupOnly(true);
    await f.orm().delete("Contact", "a");
    f.cleanupOnly(false);
    await orm.create("Contact", { id: "a" });
    const originGone =
      !(await f.backend.hasEdge(edge(manager, "Contact"))) &&
      !(await f.backend.hasEdge(edge(self, "Contact")));
    const typedUnrelatedSurvives = await f.backend.hasEdge(
      edge(unrelated, "Contact"),
    );
    // Reclamation of an old single-target locator cannot remove the replacement.
    await orm.create("Contact", { id: "old" });
    await orm.create("Contact", { id: "new" });
    const old = rel("Contractor", "a", "manager", "old"),
      newer = { ...old, toTypePrimaryFieldValue: "new" };
    await orm.createRelationship(old);
    const oldState = (await f.storage.get(
      relationAuthorityKey(edge(old, "Contact"), true),
    ))!;
    await orm.createRelationship(newer);
    const pointerKey = relationLocatorKey(edge(old, "Contact"), true),
      oldPointer = (await f.storage.get(pointerKey))!;
    await f.storage.compareExchange(
      {
        ...oldPointer,
        active: true,
        version: oldPointer.version + 1,
        authorityVersion: oldState.authorityVersion,
      },
      oldPointer.version,
    );
    f.cleanupOnly(true);
    await f.orm().delete("Contact", "old");
    f.cleanupOnly(false);
    const replacementSurvives =
      (await f.backend.hasEdge(edge(newer, "Contact"))) &&
      !(await f.backend.hasEdge(edge(old, "Contact")));
    const explicit = await f.orm().deleteRelationship(newer);
    results.push({
      deleted,
      gone,
      notRepaired,
      originGone,
      typedUnrelatedSurvives,
      replacementSurvives,
      explicitDelete:
        explicit.success && !(await f.backend.hasEdge(edge(newer, "Contact"))),
    });
  }
  return {
    memory: results[0],
    dynamoEqual: JSON.stringify(results[0]) === JSON.stringify(results[1]),
    s3Equal: JSON.stringify(results[0]) === JSON.stringify(results[2]),
  };
};

/** Actual driver calls/rows stay degree-bound as unrelated graph size grows; no family or query-result cleanup. */
export const runEndpointCleanupCost = async () => {
  const all = [];
  for (const kind of kinds) {
    const samples = [];
    for (const unrelated of [0, 1000]) {
      const f = makeFixture(kind),
        orm = f.orm();
      await orm.create("Contact", { id: "owner" });
      await orm.create("Car", { id: "target" });
      for (let i = 0; i < unrelated; i++)
        await f.backend.putEdge({
          key: {
            from: encodeRelationEntityId("Contact", `unrelated-${i}`),
            to: encodeRelationEntityId("Car", `unrelated-${i}`),
            relation: canonicalRelationName("Contact", "cars"),
          },
        });
      await orm.createRelationship(rel("Contact", "owner", "cars", "target"));
      f.reset();
      f.cleanupOnly(true);
      await f.orm().delete("Car", "target");
      f.cleanupOnly(false);
      samples.push({ ...f.metrics });
    }
    all.push({
      constant: JSON.stringify(samples[0]) === JSON.stringify(samples[1]),
      bounded:
        samples[1].queries <= 3 &&
        samples[1].rows <= 2 &&
        samples[1].reads < 50 &&
        samples[1].writes < 12,
    });
  }
  // Supplied canonical memory path uses endpoint maps, not a filtered collection sweep.
  const f = makeFixture("canonical"),
    orm = f.orm();
  await orm.create("Contact", { id: "owner" });
  await orm.create("Car", { id: "target" });
  for (let i = 0; i < 1000; i++)
    await f.canonical.updateItem(`unrelated-${i}`, {
      ...rel("Contact", `other-${i}`, "cars", `other-${i}`),
      id: `unrelated-${i}`,
      toTypeName: "Car",
      multiple: true,
    } as any);
  await orm.createRelationship(rel("Contact", "owner", "cars", "target"));
  let rows = 0,
    pages = 0;
  const incident = f.canonical.listIncidentRelationships;
  f.canonical.listIncidentRelationships = async (...args) => {
    pages++;
    const page = await incident(...args);
    rows += page.evaluatedCount;
    return page;
  };
  const identity = f.canonical.listItemsByIdentity;
  f.canonical.listItemsByIdentity = async () => {
    throw new Error("Ordinary cleanup scanned canonical relationships");
  };
  await orm.delete("Car", "target");
  f.canonical.listItemsByIdentity = identity;
  await orm.create("Car", { id: "target" });
  const noInherited =
    (
      await f.orm().listRelationships({
        relationshipItemOrigin: {
          fromTypeName: "Contact",
          fromTypeFieldName: "cars",
          fromTypePrimaryFieldValue: "owner",
        },
      })
    ).items.length === 0;
  return {
    native: all.every((result) => result.constant && result.bounded),
    canonical: pages === 1 && rows === 1 && noInherited,
  };
};

/** Every publication interruption leaves either non-active reservation evidence or discoverable committed intent. */
export const runEndpointPublicationFailures = async () => {
  const all = [];
  for (const kind of kinds) {
    const cases = [];
    for (const stage of [
      "reserve",
      "locator",
      "commit",
      "out",
      "in",
    ] as const) {
      const f = makeFixture(kind),
        orm = f.orm();
      await orm.create("Contact", { id: "owner" });
      await orm.create("Car", { id: "target" });
      const r = rel("Contact", "owner", "cars", "target"),
        key = edge(r, "Car");
      const original = f.storage.compareExchange.bind(f.storage);
      let failed = false;
      f.storage.compareExchange = async (row, version, authorityVersion) => {
        const hit =
          stage === "reserve"
            ? row.direction === "state" && !!row.pending
            : stage === "commit"
              ? row.direction === "state" && row.active && !row.pending
              : row.direction === stage && row.active;
        if (hit && !failed) {
          failed = true;
          throw new Error(`injected-${stage}`);
        }
        return original(row, version, authorityVersion);
      };
      const surfaced = await reject(() => orm.createRelationship(r));
      f.storage.compareExchange = original;
      const before = (await f.storage.get(relationAuthorityKey(key, false)))!;
      const correctAuthority =
        stage === "reserve"
          ? !before && !(await f.backend.hasEdge(key))
          : stage === "locator" || stage === "commit"
            ? !before.active &&
              !!before.pending &&
              !(await f.backend.hasEdge(key))
            : before.active &&
              !!(await f.storage.get(relationLocatorKey(key, false)))?.active;
      await f.orm().createRelationship(r); // Resume the exact intent or finish its derived maintenance.
      f.reset();
      await f.orm().createRelationship(r);
      const idempotent = f.metrics.writes === 0;
      const rows = await f.storage.list({ limit: 20 });
      f.cleanupOnly(true);
      await f.orm().delete("Car", "target");
      f.cleanupOnly(false);
      await orm.create("Car", { id: "target" });
      await f.drainHealth();
      cases.push(
        failed &&
          surfaced &&
          correctAuthority &&
          idempotent &&
          rows.records.length === 4 &&
          !(await f.backend.hasEdge(key)),
      );
    }
    all.push(cases.every(Boolean));
  }
  return { memory: all[0], dynamo: all[1], s3: all[2] };
};

/** Reclamation cannot beat write-ahead publication; a canceled reservation cannot commit after endpoint cleanup. */
export const runEndpointPublicationRaces = async () => {
  const all = [];
  for (const kind of kinds) {
    const f = makeFixture(kind),
      key = {
        from: encodeRelationEntityId("Contact", "owner"),
        to: encodeRelationEntityId("Car", "target"),
        relation: canonicalRelationName("Contact", "cars"),
      };
    // This locator has no authority and happens to name the prospective first revision.
    const locator = {
      ...relationLocatorKey(key, false),
      from: key.from,
      to: key.to,
      single: false,
      version: 1,
      authorityVersion: 2,
      active: true,
    };
    await f.storage.compareExchange(locator);
    const original = f.storage.compareExchange.bind(f.storage);
    let published = false;
    f.storage.compareExchange = async (row, version, authorityVersion) => {
      if (!published && row.direction === "locator" && !row.active) {
        published = true;
        await new RelationalIndexBackend({
          ...f.storage,
          compareExchange: original,
        }).putEdge({ key });
      }
      return original(row, version, authorityVersion);
    };
    const reclaimed = await f.backend.repairRecord(locator);
    f.storage.compareExchange = original;
    const protectedPublication =
      published &&
      !reclaimed &&
      (await f.backend.hasEdge(key)) &&
      !!(await f.storage.get(relationLocatorKey(key, false)))?.active;
    // Target cleanup cancels the reserved publication before its active CAS.
    const pendingKey = {
      ...key,
      from: encodeRelationEntityId("Contact", "pending"),
      to: encodeRelationEntityId("Car", "pending"),
    };
    let cleaned = false;
    f.storage.compareExchange = async (row, version, authorityVersion) => {
      if (
        !cleaned &&
        row.direction === "state" &&
        row.active &&
        !row.pending &&
        row.from === pendingKey.from
      ) {
        cleaned = true;
        let cursor: string | undefined;
        do {
          const page = await new RelationalIndexBackend({
            ...f.storage,
            compareExchange: original,
          }).cleanupEndpointPage(pendingKey.to, { limit: 2, cursor });
          cursor = page.cursor;
        } while (cursor);
      }
      return original(row, version, authorityVersion);
    };
    const canceled = await reject(() => f.backend.putEdge({ key: pendingKey }));
    f.storage.compareExchange = original;
    const noDelayedCommit =
      cleaned &&
      canceled &&
      !(await f.backend.hasEdge(pendingKey)) &&
      !(await f.storage.get(relationAuthorityKey(pendingKey, false)))?.pending;
    // A later single replacement wins over an older reserved writer and its old-target locator.
    const single = {
      ...key,
      from: encodeRelationEntityId("Contact", "single"),
      to: encodeRelationEntityId("Contact", "old"),
      relation: canonicalRelationName("Contact", "manager"),
    };
    await f.backend.putEdge({ key: single }, { single: true });
    const older = {
        ...single,
        to: encodeRelationEntityId("Contact", "older-attempt"),
      },
      newer = { ...single, to: encodeRelationEntityId("Contact", "new") };
    let replaced = false;
    f.storage.compareExchange = async (row, version, authorityVersion) => {
      if (
        !replaced &&
        row.direction === "state" &&
        row.active &&
        !row.pending &&
        row.to === older.to
      ) {
        replaced = true;
        await new RelationalIndexBackend({
          ...f.storage,
          compareExchange: original,
        }).putEdge({ key: newer }, { single: true });
      }
      return original(row, version, authorityVersion);
    };
    const olderFailed = await reject(() =>
      f.backend.putEdge({ key: older }, { single: true }),
    );
    f.storage.compareExchange = original;
    let cursor: string | undefined;
    do {
      const page = await f.backend.cleanupEndpointPage(older.to, {
        limit: 2,
        cursor,
      });
      cursor = page.cursor;
    } while (cursor);
    const replacementSafe =
      replaced &&
      olderFailed &&
      (await f.backend.hasEdge(newer, { single: true })) &&
      !(await f.backend.hasEdge(older, { single: true }));
    all.push({ protectedPublication, noDelayedCommit, replacementSafe });
  }
  return {
    memory: all[0],
    dynamoEqual: JSON.stringify(all[0]) === JSON.stringify(all[1]),
    s3Equal: JSON.stringify(all[0]) === JSON.stringify(all[2]),
  };
};

/** Failed canonical deletion or derived cleanup can be retried even after the canonical item is gone. */
export const runEndpointDeleteRecovery = async () => {
  const all = [];
  for (const kind of kinds) {
    const cases = [];
    for (const stage of [
      "canonical-after",
      "authority",
      "mirror",
      "item-index",
    ] as const) {
      const f = makeFixture(kind),
        orm = f.orm();
      await orm.create("Contact", { id: "owner" });
      await orm.create("Car", { id: "target", label: "old" });
      const r = rel("Contact", "owner", "cars", "target"),
        key = edge(r, "Car");
      await orm.createRelationship(r);
      let failed = false;
      const remove = f.drivers.Car.deleteItem,
        cas = f.storage.compareExchange.bind(f.storage),
        write = f.values.write.bind(f.values);
      if (stage === "canonical-after")
        f.drivers.Car.deleteItem = async (id) => {
          const result = await remove(id);
          if (!failed) {
            failed = true;
            throw new Error("after-canonical");
          }
          return result;
        };
      if (stage === "authority" || stage === "mirror")
        f.storage.compareExchange = async (row, version, authorityVersion) => {
          if (
            !failed &&
            !row.active &&
            row.direction === (stage === "authority" ? "state" : "out")
          ) {
            failed = true;
            throw new Error(stage);
          }
          return cas(row, version, authorityVersion);
        };
      if (stage === "item-index")
        f.values.write = async (...args) => {
          if (!failed && args[2]?.deleted) {
            failed = true;
            throw new Error(stage);
          }
          return write(...args);
        };
      const surfaced = await reject(() => orm.delete("Car", "target"));
      f.drivers.Car.deleteItem = remove;
      f.storage.compareExchange = cas;
      f.values.write = write;
      await f.orm().delete("Car", "target"); // Must finish, not throw ITEM_NOT_FOUND from pre-read.
      const noState = !(await f.backend.hasEdge(key));
      const noIndex = !(await f.values.terms.has!(
        qualifyIndexField("Car", "label"),
        "eq",
        "old",
        "target",
      ));
      await orm.create("Car", { id: "target", label: "new" });
      await f.drainHealth();
      cases.push(
        failed &&
          surfaced &&
          noState &&
          noIndex &&
          !(await f.backend.hasEdge(key)),
      );
    }
    // Real endpoint pages are bounded individually and drain to exhaustion.
    const f = makeFixture(kind),
      orm = f.orm();
    await orm.create("Car", { id: "degree" });
    const keys = [];
    for (let i = 0; i < 65; i++) {
      const id = `owner-${i}`;
      await orm.create("Contact", { id });
      const r = rel("Contact", id, "cars", "degree");
      await orm.createRelationship(r);
      keys.push(edge(r, "Car"));
    }
    await orm.delete("Car", "degree");
    const drained = (await f.backend.hasEdges(keys)).every((value) => !value);
    all.push(cases.every(Boolean) && drained);
  }
  // Unsupported canonical collections fail before deleting the canonical item; no silent skip.
  const c = makeFixture("canonical"),
    orm = c.orm();
  await orm.create("Car", { id: "keep" });
  const unsupported = new InMemoryDataItemDBDriver<any, "id">({
    tableName: "Unsupported",
    uniquelyIdentifyingFieldName: "id",
  });
  const limited = new TypeInfoORMService({
    ...c.config,
    getRelationshipDriver: () => unsupported,
  });
  const explicit = await reject(() => limited.delete("Car", "keep"));
  const preserved = (await c.drivers.Car.readItem("keep")).id === "keep";
  return {
    memory: all[0],
    dynamo: all[1],
    s3: all[2],
    unsupportedExplicit: explicit && preserved,
  };
};

/** Real Health repairs missing discovery evidence, reports pending/orphan state, and never activates from a locator. */
export const runEndpointHealthLifecycle = async () => {
  const all = [];
  for (const kind of kinds) {
    const f = makeFixture(kind),
      orm = f.orm();
    await orm.create("Contact", { id: "owner" });
    await orm.create("Car", { id: "target" });
    const r = rel("Contact", "owner", "cars", "target"),
      key = edge(r, "Car");
    await orm.createRelationship(r);
    const pointer = relationLocatorKey(key, false);
    await f.erase(pointer);
    f.reset();
    await f.drainHealth(false);
    const previewUnchanged =
      !(await f.storage.get(pointer)) && f.metrics.writes === 0;
    const before = await f.healthStore.listRecords({ itemsPerPage: 1000 });
    const missingReported = before.records.some(
      (row) =>
        row.scope === "relationshipIntegrity" &&
        (row.data?.issues as string[] | undefined)?.includes(
          "authorityLocatorMissing",
        ),
    );
    await f.drainHealth();
    const repaired = !!(await f.storage.get(pointer))?.active;
    f.cleanupOnly(true);
    await f.orm().delete("Car", "target");
    f.cleanupOnly(false);
    const repairedCleanupWorks = !(await f.backend.hasEdge(key));
    // A locator whose authority is gone is discovery garbage, never creation evidence.
    await orm.create("Contact", { id: "orphan" });
    await orm.create("Car", { id: "orphan" });
    const orphanKey = edge(rel("Contact", "orphan", "cars", "orphan"), "Car");
    const orphan = {
      ...relationLocatorKey(orphanKey, false),
      from: orphanKey.from,
      to: orphanKey.to,
      single: false,
      version: 1,
      authorityVersion: 2,
      active: true,
    };
    await f.storage.compareExchange(orphan);
    await f.drainHealth();
    const orphanRetired =
      !(await f.storage.get(orphan))?.active &&
      !(await f.storage.get(relationAuthorityKey(orphanKey, false))) &&
      !(await f.backend.hasEdge(orphanKey));
    // A failed reservation remains visible but Health cannot commit it from its locator.
    const pendingKey = edge(rel("Contact", "owner", "cars", "orphan"), "Car");
    const original = f.storage.compareExchange.bind(f.storage);
    let failed = false;
    f.storage.compareExchange = async (row, version, authorityVersion) => {
      if (
        !failed &&
        row.direction === "state" &&
        row.active &&
        !row.pending &&
        row.to === pendingKey.to
      ) {
        failed = true;
        throw new Error("pending-publication");
      }
      return original(row, version, authorityVersion);
    };
    await reject(() => f.backend.putEdge({ key: pendingKey }));
    f.storage.compareExchange = original;
    await f.drainHealth();
    const pendingState = (await f.storage.get(
      relationAuthorityKey(pendingKey, false),
    ))!;
    const pendingNotActivated =
      !!pendingState.pending &&
      !pendingState.active &&
      !(await f.backend.hasEdge(pendingKey));
    const findings = await f.healthStore.listRecords({ itemsPerPage: 1000 });
    const pendingVisible = findings.records.some(
      (row) =>
        row.scope === "relationshipIntegrity" &&
        (row.data?.issues as string[] | undefined)?.includes(
          "pendingPublication",
        ),
    );
    // Once its endpoint is strongly absent, Health can cancel the exact reservation.
    await f.drivers.Car.deleteItem("orphan");
    await f.drainHealth();
    const pendingCanceled = !(
      await f.storage.get(relationAuthorityKey(pendingKey, false))
    )?.pending;
    all.push({
      previewUnchanged,
      missingReported,
      repaired,
      repairedCleanupWorks,
      orphanRetired,
      pendingNotActivated,
      pendingVisible,
      pendingCanceled,
    });
  }
  // Canonical memory's actual endpoint map is also covered by Health's canonical sweep.
  const c = makeFixture("canonical"),
    orm = c.orm();
  await orm.create("Contact", { id: "owner" });
  await orm.create("Car", { id: "target" });
  const r = rel("Contact", "owner", "cars", "target");
  await orm.createRelationship(r);
  const target = JSON.stringify(["Car", "string", "target"]);
  c.canonical.endpointRecords.delete(target);
  await c.drainHealth(false);
  const canonicalPreview = !c.canonical.endpointRecords.has(target);
  await c.drainHealth();
  const canonicalRepaired = !!c.canonical.endpointRecords.get(target)?.size;
  const scan = c.canonical.listItemsByIdentity;
  c.canonical.listItemsByIdentity = async () => {
    throw new Error("Cleanup scanned after Health repair");
  };
  await orm.delete("Car", "target");
  c.canonical.listItemsByIdentity = scan;
  const canonicalCleaned =
    (
      await c.canonical.listIncidentRelationships(
        { typeName: "Car", id: "target" },
        { limit: 4 },
      )
    ).items.length === 0;
  return {
    memory: all[0],
    dynamoEqual: JSON.stringify(all[0]) === JSON.stringify(all[1]),
    s3Equal: JSON.stringify(all[0]) === JSON.stringify(all[2]),
    canonicalPreview,
    canonicalRepaired,
    canonicalCleaned,
  };
};

/** Intent-qualified conditional observations resist stale repair even after an externally lost artifact resets its local version. */
export const runEndpointIntentObservationGuard = async () => {
  const all = [];
  for (const kind of kinds) {
    const f = makeFixture(kind),
      old = {
        from: encodeRelationEntityId("Contact", "s"),
        to: encodeRelationEntityId("Contact", "t"),
        relation: canonicalRelationName("Contact", "manager"),
      };
    await f.backend.putEdge({ key: old }, { single: true });
    const pointer = relationLocatorKey(old, true),
      observed = (await f.storage.get(pointer))!;
    await f.backend.removeEdge(old);
    // Out-of-band locator loss followed by a newer intent can reuse a numeric local version.
    await f.erase(pointer);
    await f.backend.putEdge(
      { key: old, metadata: { newer: true } },
      { single: true },
    );
    const current = (await f.storage.get(pointer))!;
    const sameLocal = { ...current, version: observed.version };
    await f.storage.compareExchange(
      sameLocal,
      current.version,
      current.authorityVersion,
    );
    const staleWrite = await f.storage.compareExchange(
      { ...observed, version: observed.version + 1, active: false },
      observed.version,
      observed.authorityVersion,
    );
    const guarded =
      !staleWrite &&
      !!(await f.storage.get(pointer))?.active &&
      (await f.backend.hasEdge(old, { single: true }));
    all.push(guarded);
  }
  return { memory: all[0], dynamo: all[1], s3: all[2] };
};

/** Canonical endpoint maps clean removed definitions, self edges and partial deletes without a collection scan. */
export const runCanonicalEndpointLifecycle = async () => {
  const f = makeFixture("canonical"),
    orm = f.orm();
  for (const id of ["same", "other"]) await orm.create("Contact", { id });
  await orm.create("Car", { id: "same", label: "old" });
  await orm.createRelationship(rel("Contact", "same", "cars", "same"));
  await orm.createRelationship(rel("Contact", "other", "cars", "same"));
  await orm.createRelationship(rel("Contact", "same", "mentors", "same"));
  await orm.createRelationship(rel("Contact", "other", "manager", "same"));
  const field = f.map.Contact.fields!.cars;
  delete f.map.Contact.fields!.cars;
  const scan = f.canonical.listItemsByIdentity;
  const prohibitScan = async () => {
    throw new Error("Canonical lifecycle scanned");
  };
  f.canonical.listItemsByIdentity = prohibitScan;
  const remove = f.drivers.Car.deleteItem;
  let interrupted = false;
  f.drivers.Car.deleteItem = async (id) => {
    const result = await remove(id);
    if (!interrupted) {
      interrupted = true;
      throw new Error("canonical-delete-after");
    }
    return result;
  };
  const surfaced = await reject(() => orm.delete("Car", "same"));
  f.drivers.Car.deleteItem = remove;
  await f.orm().delete("Car", "same");
  await orm.create("Car", { id: "same", label: "new" });
  f.map.Contact.fields!.cars = field;
  f.canonical.listItemsByIdentity = scan;
  const noCars =
    (
      await f.orm().listRelationships({
        relationshipItemOrigin: {
          fromTypeName: "Contact",
          fromTypeFieldName: "cars",
          fromTypePrimaryFieldValue: "same",
        },
      })
    ).items.length === 0;
  const typedSelfSurvives =
    (
      await f.orm().listRelationships({
        relationshipItemOrigin: {
          fromTypeName: "Contact",
          fromTypeFieldName: "mentors",
          fromTypePrimaryFieldValue: "same",
        },
      })
    ).items.length === 1;
  f.canonical.listItemsByIdentity = prohibitScan;
  await f.orm().delete("Contact", "same");
  await orm.create("Contact", { id: "same" });
  const originAndTargetClean =
    (
      await f.canonical.listIncidentRelationships(
        { typeName: "Contact", id: "same" },
        { limit: 10 },
      )
    ).items.length === 0;
  f.canonical.listItemsByIdentity = scan;
  await f.drainHealth();
  const noRevival =
    (
      await f.canonical.listIncidentRelationships(
        { typeName: "Contact", id: "same" },
        { limit: 10 },
      )
    ).items.length === 0;
  return {
    surfaced,
    noCars,
    typedSelfSurvives,
    originAndTargetClean,
    noRevival,
  };
};

/** Failed post-create endpoint checks compensate only their own commit, preserving a concurrent replacement. */
export const runEndpointPostcheckReplacement = async () => {
  const all = [];
  for (const kind of [...kinds, "canonical"] as const) {
    const f = makeFixture(kind),
      orm = f.orm();
    for (const id of ["owner", "old", "new"])
      await orm.create("Contact", { id });
    const old = rel("Contact", "owner", "manager", "old"),
      newer = { ...old, toTypePrimaryFieldValue: "new" };
    const read = f.drivers.Contact.readItemStronglyConsistent!;
    let oldReads = 0;
    f.drivers.Contact.readItemStronglyConsistent = async (id) => {
      if (id === "old" && ++oldReads === 2) {
        await f.orm().createRelationship(newer);
        return { id: "absent-observation" };
      }
      return read(id);
    };
    const surfaced = await reject(() => orm.createRelationship(old));
    f.drivers.Contact.readItemStronglyConsistent = read;
    const page = await f.orm().listRelationships({
      relationshipItemOrigin: {
        fromTypeName: "Contact",
        fromTypeFieldName: "manager",
        fromTypePrimaryFieldValue: "owner",
      },
    });
    await f.drainHealth();
    all.push(
      surfaced &&
        page.items.length === 1 &&
        page.items[0].toTypePrimaryFieldValue === "new",
    );
  }
  return { memory: all[0], dynamo: all[1], s3: all[2], canonical: all[3] };
};

/** Real Health's stale locator CAS cannot retire a locator refreshed by a new publication. */
export const runEndpointHealthPublicationRace = async () => {
  const all = [];
  for (const kind of kinds) {
    const f = makeFixture(kind),
      orm = f.orm();
    for (const id of ["owner", "old", "new"])
      await orm.create("Contact", { id });
    const old = rel("Contact", "owner", "manager", "old"),
      newer = { ...old, toTypePrimaryFieldValue: "new" },
      key = edge(old, "Contact");
    await orm.createRelationship(old);
    const pointerKey = relationLocatorKey(key, true),
      observed = (await f.storage.get(pointerKey))!;
    await orm.createRelationship(newer);
    const tombstone = (await f.storage.get(pointerKey))!;
    await f.storage.compareExchange(
      { ...observed, version: tombstone.version + 1 },
      tombstone.version,
      tombstone.authorityVersion,
    );
    const cas = f.storage.compareExchange.bind(f.storage);
    let interleaved = false;
    f.storage.compareExchange = async (row, version, authorityVersion) => {
      if (
        !interleaved &&
        row.direction === "locator" &&
        !row.active &&
        row.to === key.to
      ) {
        interleaved = true;
        await f.orm().createRelationship(old);
      }
      return cas(row, version, authorityVersion);
    };
    await f.drainHealth();
    f.storage.compareExchange = cas;
    all.push(
      interleaved &&
        !!(await f.storage.get(pointerKey))?.active &&
        (await f.backend.hasEdge(key, { single: true })),
    );
  }
  return { memory: all[0], dynamo: all[1], s3: all[2] };
};

/** Health reports ambiguous locators without reconstructing intent, and repairs malformed lookup only from valid authority. */
export const runEndpointHealthAmbiguousLocator = async () => {
  const all = [];
  for (const kind of kinds) {
    const f = makeFixture(kind),
      orm = f.orm();
    await orm.create("Contact", { id: "owner" });
    await orm.create("Car", { id: "target" });
    const key = edge(rel("Contact", "owner", "cars", "target"), "Car");
    await orm.createRelationship(rel("Contact", "owner", "cars", "target"));
    const pointer = relationLocatorKey(key, false),
      row = (await f.storage.get(pointer))!;
    await f.storage.compareExchange(
      { ...row, from: "wrong-origin", version: row.version + 1 },
      row.version,
      row.authorityVersion,
    );
    await f.drainHealth();
    const healed = (await f.storage.get(pointer))?.from === key.from;
    const state = (await f.storage.get(relationAuthorityKey(key, false)))!;
    await f.storage.compareExchange(
      { ...state, authorityVersion: -1, version: state.version + 1 },
      state.version,
    );
    const before = JSON.stringify(await f.storage.get(pointer));
    await f.drainHealth();
    const records = await f.healthStore.listRecords({ itemsPerPage: 1000 });
    const reported = records.records.some(
      (r) =>
        r.scope === "relationshipIntegrity" &&
        (r.data?.issues as string[] | undefined)?.includes(
          "ambiguousAuthorityLocator",
        ),
    );
    all.push(
      healed &&
        reported &&
        before === JSON.stringify(await f.storage.get(pointer)) &&
        !(await f.backend.hasEdge(key)) &&
        (await f.storage.get(state))?.authorityVersion === -1,
    );
  }
  return { memory: all[0], dynamo: all[1], s3: all[2] };
};

/** Shared actual native adapter fixture for cross-type query conformance. */
export { makeFixture as createEndpointAuthorityFixture };

/** Native and canonical endpoint deletion both complete after 256 authoritative pages. */
export const runEndpointCleanupLargeDegree = async () => {
  const cases = [];
  for (const kind of ["memory", "canonical"] as const) {
    const f = makeFixture(kind);
    let pages = 0;
    let completed = 0;
    const orm = new TypeInfoORMService({
      ...f.config,
      createRelationshipCleanupItem: async () => {
        completed++;
      },
    });
    const target = "degree-test";
    const id = encodeRelationEntityId("Car", target);
    await orm.create("Car", { id: target });
    for (let index = 0; index < 260; index++) {
      const owner = `degree-owner-${index}`;
      await orm.create("Contact", { id: owner });
      await orm.createRelationship(rel("Contact", owner, "cars", target));
    }
    const indexedPage = f.backend.cleanupEndpointPage.bind(f.backend);
    f.backend.cleanupEndpointPage = async (entity, options) => {
      if (entity === id) pages++;
      return indexedPage(entity, { ...options, limit: 1 });
    };
    const canonicalPage = f.canonical.listIncidentRelationships;
    f.canonical.listIncidentRelationships = async (endpoint, options) => {
      if (endpoint.id === target) pages++;
      return canonicalPage(endpoint, { ...options, limit: 1 });
    };
    await orm.delete("Car", target);
    const traversed = pages;
    await orm.create("Car", { id: target });
    const result = await orm.list("Contact", {
      criteria: {
        related: {
          fromTypeName: "Contact",
          fieldName: "cars",
          direction: "out",
          item: target,
        },
      },
    });
    cases.push({
      traversed: traversed > 256,
      completed,
      noResidual: !result.items.length,
    });
  }
  return { indexed: cases[0], canonical: cases[1] };
};
