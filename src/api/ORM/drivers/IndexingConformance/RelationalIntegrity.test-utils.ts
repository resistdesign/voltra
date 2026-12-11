import {
  RelationalIndexBackend,
  relationAuthorityKey,
  type RelationalIndexStorage,
} from "../../../Indexing/rel/RelationalIndexBackend";
import { relationalCandidateSource } from "../../../Indexing/rel/candidateSource";
import { encodeRelationEntityId } from "../../../Indexing/rel/entityIdentity";
import { compareDocId } from "../../../Indexing/docId";
import { searchIndex } from "../../../Indexing/query/SearchIndex";
import { InMemoryRelationalIndexStorage } from "../InMemoryDataItemDBDriver/Indexing/RelationalInMemoryBackend";
import { StructuredInMemoryBackend } from "../InMemoryDataItemDBDriver/Indexing/StructuredInMemoryBackend";
import { createRelationEdgesDdbDependencies } from "../DynamoDBDataItemDBDriver/Indexing/RelationalDdb";
import { InMemoryDynamoQueryClient } from "../DynamoDBDataItemDBDriver/Indexing/InMemoryDynamoQueryClient.test-utils";
import { createRelationalS3Storage } from "../S3FileItemDBDriver/Indexing/RelationalS3Backend";
import { InMemoryS3IndexObjectStore } from "../S3FileItemDBDriver/Indexing/S3IndexObjectStore.test-utils";

/** Native adapters, independent expected sets, injected write failures and interleaved mutation/repair. */
export const runRelationalIntegrity = async () => {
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
    const backend = new RelationalIndexBackend(storage);
    const from = encodeRelationEntityId("Source#|", "same#|"),
      relation = "Source#|.targets";
    const expected = [
      "%",
      "#",
      "a",
      "aa",
      "😀",
      ...Array.from(
        { length: 1000 },
        (_, i) => `item-${String(i).padStart(4, "0")}`,
      ),
    ].sort(compareDocId);
    for (const id of expected)
      await backend.putEdge({
        key: { from, to: encodeRelationEntityId("Target", id), relation },
      });
    // A different type and a numeric primary cannot collapse into Target/string identity.
    await backend.putEdge({
      key: {
        from: encodeRelationEntityId("Other", "same#|"),
        to: encodeRelationEntityId("Target", "a"),
        relation,
      },
    });
    if (storage instanceof InMemoryRelationalIndexStorage) {
      storage.records.values = () => {
        throw new Error(
          "Relationship read enumerated the full memory collection",
        );
      };
      storage.records[Symbol.iterator] = () => {
        throw new Error("Relationship read copied the full memory collection");
      };
    }
    const raw = await backend.getOutgoing(from, relation, { limit: 1_025 });
    const requested = expected.map((id) => ({
      from,
      to: encodeRelationEntityId("Target", id),
      relation,
    }));
    const membership = await backend.hasEdges(requested);
    const largeRawPage =
      raw.edges.length === expected.length &&
      raw.edges.every((edge, index) => edge.key.to === requested[index].to) &&
      !raw.nextCursor;
    const largeMembership =
      membership.length === requested.length && membership.every(Boolean);
    const seen: (string | number)[] = [];
    let cursor: string | undefined,
      maxReads = 0;
    const values = new StructuredInMemoryBackend();
    do {
      const source = relationalCandidateSource({
        backend: new RelationalIndexBackend(storage),
        entityId: from,
        relation,
        direction: "out",
        memberType: "Target",
        verify: async () => true,
      });
      const page = await searchIndex(
        { values },
        { type: "all" },
        {
          typeName: "Target",
          limit: 7,
          cursor,
          allItems: source,
          verifyCandidates: async (ids) => ids.map((id) => ({ id, order: [] })),
        },
      );
      seen.push(...page.candidateIds);
      cursor = page.cursor;
      maxReads = Math.max(maxReads, page.diagnostics?.backendPagesRead ?? 0);
    } while (cursor);
    const incoming = await backend.getIncoming(
      encodeRelationEntityId("Target", "a"),
      relation,
    );
    const boundary = await backend.getOutgoing(from, relation, { limit: 1 });
    await backend.removeEdge(boundary.edges[0].key);
    const resumed = await new RelationalIndexBackend(storage).getOutgoing(
      from,
      relation,
      { limit: 1, cursor: boundary.nextCursor },
    );
    let badCursor = false;
    try {
      await backend.getIncoming(from, relation, {
        cursor: boundary.nextCursor,
      });
    } catch {
      badCursor = true;
    }
    const numeric = encodeRelationEntityId("Target", 1),
      text = encodeRelationEntityId("Target", "1");
    const failureKey = { from: "failure", to: "target", relation: "fault" };
    let fail = true;
    const failed = new RelationalIndexBackend({
      ...storage,
      get: storage.get.bind(storage),
      query: storage.query.bind(storage),
      list: storage.list.bind(storage),
      compareExchange: async (row, version, authorityVersion) => {
        if (fail && row.direction === "in") {
          fail = false;
          throw new Error("injected");
        }
        return storage.compareExchange(row, version, authorityVersion);
      },
    });
    try {
      await failed.putEdge({ key: failureKey });
    } catch {}
    const state = (await storage.get(relationAuthorityKey(failureKey, false)))!;
    const missing = await backend.inspectRecord(state);
    await failed.putEdge({ key: failureKey });
    const partialRepaired =
      (await backend.inspectRecord(state)).length === 0 &&
      (await backend.hasEdge(failureKey));
    // Missing authority is ambiguous; no mirror can recreate it.
    const orphanKey = {
      entityId: "orphan",
      relation: "fault",
      direction: "out" as const,
      otherId: "absent",
    };
    await storage.compareExchange({
      ...orphanKey,
      version: 1,
      active: true,
      from: "orphan",
      to: "absent",
      single: false,
      authorityVersion: 1,
    });
    const orphan = (await storage.get(orphanKey))!;
    const ambiguous =
      (await backend.inspectRecord(orphan)).includes(
        "ambiguousAuthorityMissing",
      ) &&
      !(await backend.repairRecord(orphan)) &&
      !(await backend.hasEdge({
        from: "orphan",
        to: "absent",
        relation: "fault",
      }));
    // An observed state cannot repair or invalidate a newer replacement.
    await backend.putEdge(
      { key: { from: "single", to: "old", relation: "single" } },
      { single: true },
    );
    const old = (await storage.get(
      relationAuthorityKey(
        { from: "single", to: "old", relation: "single" },
        true,
      ),
    ))!;
    await backend.putEdge(
      { key: { from: "single", to: "new", relation: "single" } },
      { single: true },
    );
    const concurrencySafe =
      !(await backend.invalidateRecord(old)) &&
      !(await backend.repairRecord(old)) &&
      (await backend.hasEdge({
        from: "single",
        to: "new",
        relation: "single",
      })) &&
      !(await backend.hasEdge({
        from: "single",
        to: "old",
        relation: "single",
      }));
    const newState = (await storage.get(
      relationAuthorityKey(
        { from: "single", to: "new", relation: "single" },
        true,
      ),
    ))!;
    await backend.removeEdge({ from: "single", to: "new", relation: "single" });
    const noResurrection =
      !(await backend.repairRecord(newState)) &&
      !(await backend.hasEdge({
        from: "single",
        to: "new",
        relation: "single",
      }));
    let maintenanceCursor: string | undefined,
      count = 0,
      bounded = true;
    do {
      const page = await backend.listRecords({
        limit: 17,
        cursor: maintenanceCursor,
      });
      count += page.records.length;
      bounded &&=
        page.records.length <= 17 &&
        (!page.cursor || page.cursor !== maintenanceCursor);
      maintenanceCursor = page.cursor;
    } while (maintenanceCursor);
    results.push({
      exact: JSON.stringify(seen) === JSON.stringify(expected),
      unique: new Set(seen).size,
      total: seen.length,
      boundedReads: maxReads <= 68,
      largeRawPage,
      largeMembership,
      typeIsolation: incoming.edges.length === 2 && numeric !== text,
      deletedBoundaryResumes:
        resumed.edges.length === 1 &&
        resumed.edges[0].key.to !== boundary.edges[0].key.to,
      badCursor,
      missingMirrorDetected: missing.includes("inMirrorMissing"),
      partialRepaired,
      ambiguous,
      concurrencySafe,
      noResurrection,
      maintenanceBounded: bounded && count >= expected.length * 3,
    });
  }
  return {
    memory: results[0],
    dynamoEqual: JSON.stringify(results[0]) === JSON.stringify(results[1]),
    s3Equal: JSON.stringify(results[0]) === JSON.stringify(results[2]),
  };
};

/** Race the actual authority CAS and interrupt repair with a committed delete. */
export const runRelationalInterleavings = async () => {
  const storages: RelationalIndexStorage[] = [
    new InMemoryRelationalIndexStorage(),
    createRelationEdgesDdbDependencies({
      client: new InMemoryDynamoQueryClient(),
      table: { tableName: "Race" },
    }),
    createRelationalS3Storage(new InMemoryS3IndexObjectStore()),
  ];
  const results = [];
  for (const storage of storages) {
    const backend = new RelationalIndexBackend(storage);
    const outcomes = await Promise.allSettled([
      backend.putEdge(
        { key: { from: "one", to: "a", relation: "r" } },
        { single: true },
      ),
      backend.putEdge(
        { key: { from: "one", to: "b", relation: "r" } },
        { single: true },
      ),
    ]);
    const winner = (await backend.getOutgoing("one", "r")).edges;
    const singleCAS =
      outcomes.filter((r) => r.status === "fulfilled").length === 1 &&
      winner.length === 1;
    const key = winner[0].key,
      state = (await storage.get(relationAuthorityKey(key, true)))!;
    const inKey = {
      entityId: key.to,
      relation: key.relation,
      direction: "in" as const,
      otherId: key.from,
    };
    const incoming = (await storage.get(inKey))!;
    await storage.compareExchange(
      { ...incoming, active: false, version: incoming.version + 1 },
      incoming.version,
    );
    let interrupted = false;
    const race = new RelationalIndexBackend({
      get: storage.get.bind(storage),
      list: storage.list.bind(storage),
      query: storage.query.bind(storage),
      compareExchange: async (record, version, authorityVersion) => {
        if (!interrupted && record.direction === "in" && record.active) {
          interrupted = true;
          await backend.removeEdge(key);
        }
        return storage.compareExchange(record, version, authorityVersion);
      },
    });
    const repaired = await race.repairRecord(state);
    const deleteWins =
      interrupted &&
      !repaired &&
      !(await backend.hasEdge(key)) &&
      (await backend.getIncoming(key.to, key.relation)).edges.length === 0;
    await backend.putEdge({ key }, { single: true });
    const observation = (await storage.get(relationAuthorityKey(key, true)))!;
    const mirror = (await storage.get(inKey))!;
    await storage.compareExchange(
      { ...mirror, active: false, version: mirror.version + 1 },
      mirror.version,
    );
    let replaced = false;
    const replacementRace = new RelationalIndexBackend({
      get: storage.get.bind(storage),
      list: storage.list.bind(storage),
      query: storage.query.bind(storage),
      compareExchange: async (record, version, authorityVersion) => {
        if (!replaced && record.direction === "in" && record.active) {
          replaced = true;
          await backend.putEdge(
            { key, metadata: { updated: true } },
            { single: true },
          );
        }
        return storage.compareExchange(record, version, authorityVersion);
      },
    });
    const staleRepaired = await replacementRace.repairRecord(observation);
    const replacementWins =
      replaced &&
      !staleRepaired &&
      (await backend.getIncoming(key.to, key.relation)).edges[0]?.metadata
        ?.updated === true;
    const batch = await backend.hasEdges(
      [{ ...key, to: "a" }, { ...key, to: "b" }, key],
      { single: true },
    );
    const exactBatch = batch[2] && batch.filter(Boolean).length === 2;
    const finalState = (await storage.get(relationAuthorityKey(key, true)))!;
    const outKey = {
      entityId: key.from,
      relation: key.relation,
      direction: "out" as const,
      otherId: key.to,
    };
    const out = (await storage.get(outKey))!;
    await storage.compareExchange(
      { ...out, metadata: { corrupted: true }, version: out.version + 1 },
      out.version,
    );
    const metadataDetected = (await backend.inspectRecord(finalState)).includes(
      "outMirrorMismatch",
    );
    const metadataRepaired =
      metadataDetected &&
      (await backend.repairRecord(finalState)) &&
      (await backend.getOutgoing(key.from, key.relation)).edges[0]?.metadata
        ?.updated === true;
    results.push({
      singleCAS,
      deleteWins,
      replacementWins,
      exactBatch,
      metadataRepaired,
    });
  }
  return {
    singleCAS: results.every((r) => r.singleCAS),
    deleteWins: results.every((r) => r.deleteWins),
    replacementWins: results.every((r) => r.replacementWins),
    exactBatch: results.every((r) => r.exactBatch),
    metadataRepaired: results.every((r) => r.metadataRepaired),
  };
};

/** S3 may lose an object after listing; its evaluated position must still advance to later members. */
export const runRelationalHydrationRace = async () => {
  const store = new InMemoryS3IndexObjectStore(),
    storage = createRelationalS3Storage(store),
    backend = new RelationalIndexBackend(storage);
  await backend.putEdge({ key: { from: "source", to: "a", relation: "r" } });
  await backend.putEdge({ key: { from: "source", to: "b", relation: "r" } });
  const original = store.list.bind(store);
  let dropped = false;
  store.list = async (prefix, options) => {
    const page = await original(prefix, options);
    if (!dropped && prefix.includes("%23out/") && page.keys.length) {
      dropped = true;
      await store.delete(page.keys[0]);
    }
    return page;
  };
  const first = await backend.getOutgoing("source", "r", { limit: 1 });
  const next = await new RelationalIndexBackend(storage).getOutgoing(
    "source",
    "r",
    { limit: 1, cursor: first.nextCursor },
  );
  return {
    dropped,
    emptyHasPosition:
      first.edges.length === 0 &&
      !!first.nextCursor &&
      first.evaluatedCount === 1,
    nextExact: next.edges.length === 1 && next.edges[0].key.to === "b",
  };
};
