import { qualifyIndexField } from "../../src/api/Indexing/fieldQualification";
/** Adversarial native recovery: actual canonical, derived and conditional operations through the SDK double. */
import { fixtureManifest } from "../../site/testing/fixtures";
import { equal } from "../../site/testing/report";
import { localEnvironment } from "../../site/testing/drivers/localEnvironment";
const run = "e2e-3123456789abcdef01234567",
  revision = "a".repeat(40),
  m = fixtureManifest(run);
const environment = await localEnvironment(run);
const { handlePrivateSupport } =
  await import("../../site/testing/drivers/nativeSupport");
const { FixtureStorage, capacityTotals, measureNative } =
  await import("../../site/testing/drivers/fixtureStorage");
const { mappedFixtureORM } =
  await import("../../site/testing/advancedScenarios");
const { TypeInfoORMService } =
  await import("../../src/api/ORM/TypeInfoORMService");
const { DEMO_ORM_CONFIG } = await import("../../site/api/routeMap");
const { relationalBackend } = await import("../../site/api/indexing");
const { relationLocatorKey } =
  await import("../../src/api/Indexing/rel/RelationalIndexBackend");
const { encodeRelationEntityId } =
  await import("../../src/api/Indexing/rel/entityIdentity");
const { canonicalRelationName } =
  await import("../../src/api/Indexing/rel/relationIdentity");
const storage = new FixtureStorage(environment.ddbClient),
  orm = new TypeInfoORMService({
    ...DEMO_ORM_CONFIG,
    observability: undefined,
  });
const call = async (action: "seed" | "cleanup" | "edges", start = 0) => {
  const result: any = await handlePrivateSupport(
    { voltraLiveE2E: { run, revision, action, start } },
    revision,
  );
  if (result.value.supportError) throw new Error(result.value.supportError);
  return result.value;
};
try {
  equal(
    capacityTotals([
      { ReadCapacityUnits: 2, CapacityUnits: 5, Table: { CapacityUnits: 5 } },
      {
        WriteCapacityUnits: 3,
        GlobalSecondaryIndexes: { x: { CapacityUnits: 3 } },
      },
    ]),
    { read: 2, write: 3 },
  );
  let tick = 0;
  const timed = await handlePrivateSupport(
    { voltraLiveE2E: { run, revision, action: "seed", start: 0 } },
    revision,
    () => tick++ * 19000,
  );
  equal(timed.value.next, 1); // Conservative time model returns exact progress instead of attempting twenty rows.
  equal((await call("seed", 1)).next, 20); // Interrupt preparation here; all later rows remain unreserved.
  await call("edges");
  const { PutItemCommand, GetItemCommand, BatchWriteItemCommand } =
    await import("@aws-sdk/client-dynamodb");
  const { marshall } = await import("@aws-sdk/util-dynamodb");
  const { buildStructuredTermItem } =
    await import("../../src/api/Indexing/structured/StructuredIndexRecords");
  const p5 = m.rows.find(
    (r) => r.type === "CommunityPost" && r.item.id === m.id("p5"),
  )!;
  await storage.removeCanonical(p5);
  await orm.removeItemIndexes(p5.type, p5.item); // Metadata is now empty, but simulate termination with one remaining posting.
  const dangling = buildStructuredTermItem(
    qualifyIndexField("CommunityPost", "title"),
    "Plain log",
    "eq",
    p5.item.id,
  );
  await environment.ddbClient.send(
    new PutItemCommand({
      TableName: "LocalUnifiedIndex",
      Item: marshall(dangling),
    }),
  );
  const guardedRow = m.rows.find((r) => r.item.id === m.id("p4"))!;
  const snapshot = await storage.assertOwned(guardedRow);
  const canonical = environment.offline.rows
    .get("Local-CommunityPost")!
    .get(JSON.stringify(guardedRow.item.id));
  canonical.run = "foreign-replacement";
  let refused = false;
  try {
    await storage.deleteSnapshot(guardedRow, snapshot);
  } catch {
    refused = true;
  }
  equal(refused, true);
  equal(canonical.run, "foreign-replacement");
  canonical.run = run;
  const { ScopedHealthStore } =
    await import("../../site/testing/drivers/scopedHealthStore");
  const health = await new ScopedHealthStore(run).load();
  await health.putRecord("foreign", {
    kind: "custom",
    scope: "test",
    data: {},
  });
  await health.putRecord("owned", { kind: "custom", scope: "test", data: {} });
  const healthForeign = environment.offline.rows
    .get("LocalHealth")!
    .get(JSON.stringify(`${run}/health/foreign`));
  healthForeign.voltraFixtureRun = "foreign";
  const mapped = mappedFixtureORM(DEMO_ORM_CONFIG);
  await mapped.reindexStoredItem("CommunityPost", m.id("p0")); // Terminate before scenario finally.
  const orphan = m.rows.find(
    (r) => r.type === "CommunityComment" && r.item.id === m.id("c1"),
  )!;
  await storage.removeCanonical(orphan); // Canonical absence is not index absence.
  const edge = {
    from: encodeRelationEntityId("Community", m.id("a")),
    to: encodeRelationEntityId("CommunityPost", m.id("p0")),
    relation: canonicalRelationName("Community", "posts"),
  };
  const locator = await relationalBackend.readRecord!(
    relationLocatorKey(edge, false),
  );
  await storage.removeDerivedRelationship(locator!); // Terminate before mirror/locator finally.
  // A denied row with an unprovable marker must be preserved, including its derived evidence.
  const forbidden = {
    from: encodeRelationEntityId("CommunityMember", m.id("a")),
    to: encodeRelationEntityId("CommunityMember", m.id("a!")),
    relation: canonicalRelationName("CommunityMember", "sealedFriends"),
  };
  await relationalBackend.putEdge({ key: forbidden }, { single: false });
  const deniedEvidence: any = await handlePrivateSupport(
    { voltraLiveE2E: { run, revision, action: "negativeEvidence" } },
    revision,
  );
  equal(
    deniedEvidence.value.supportError.includes(
      "DENIED_RELATIONSHIP_MUTATION_PERSISTED",
    ),
    true,
  );
  const denied = m.mutations.at(-1)!;
  await storage.seed({ ...denied, item: { ...denied.item, value: "foreign" } });
  await orm.indexItemIndexes(denied.type, { ...denied.item, value: "foreign" });
  const foreign = await DEMO_ORM_CONFIG.indexing!.backend.values.documents!.get(
    denied.item.id,
    denied.type,
  );
  const residuals: string[] = [];
  let position: number | undefined = 0;
  // Stop/restart cleanup after the first returned exact progress boundary.
  const first = await call("cleanup");
  equal(
    first.residuals.some((r: string) =>
      r.includes("foreign:CommunityRestricted"),
    ),
    true,
  );
  equal(
    first.residuals.some((r: string) => r.includes("HEALTH_CLEANUP_RESIDUALS")),
    true,
  );
  equal(healthForeign.voltraFixtureRun, "foreign");
  equal(
    environment.offline.rows
      .get("LocalHealth")!
      .has(JSON.stringify(`${run}/health/owned`)),
    false,
  );
  position = first.next;
  while (position !== undefined) {
    const r = await call("cleanup", position);
    residuals.push(...r.residuals);
    position = r.next;
  }
  equal(residuals, []);
  equal((await storage.read(denied))?.value, "foreign");
  equal(
    await DEMO_ORM_CONFIG.indexing!.backend.values.documents!.get(
      denied.item.id,
      denied.type,
    ),
    foreign,
  );
  equal(
    await DEMO_ORM_CONFIG.indexing!.backend.values.documents!.get(
      m.id("p0"),
      "CommunityPost",
    ),
    {},
  );
  equal(await storage.read(orphan), undefined);
  equal(
    (
      await environment.offline.indexes.getItem({
        TableName: "LocalUnifiedIndex",
        Key: { pk: dangling.pk, sk: dangling.sk },
      })
    ).Item,
    undefined,
  );
  healthForeign.voltraFixtureRun = run;
  // Recover the first batch after fixing the synthetic ownership conflict externally.
  environment.offline.rows
    .get("Local-CommunityRestricted")!
    .get(JSON.stringify(denied.item.id)).value = denied.item.value;
  equal((await call("cleanup")).residuals, []);
  let next: number | undefined = 0;
  while (next !== undefined) {
    const r = await call("cleanup", next);
    equal(r.residuals, []);
    next = r.next;
  }
  equal(
    [...environment.offline.rows].flatMap(([, rows]) => [...rows]).length,
    0,
  );
  // Pre-existing fixed identities block conditional preparation, with canonical AND derived state untouched.
  for (const [type, id] of [
    ["CommunityReceipt", 0],
    ["CommunityMember", "0"],
  ] as const) {
    const position = m.rows.findIndex(
        (r) => r.type === type && r.item.id === id,
      ),
      row = m.rows[position];
    const foreignRow = { ...row.item, run: "preexisting-foreign" };
    await storage.seed({ type, item: foreignRow });
    await orm.indexItemIndexes(type, foreignRow);
    const before = environment.offline.indexes.snapshotMap("LocalUnifiedIndex");
    const failure: any = await handlePrivateSupport(
      { voltraLiveE2E: { run, revision, action: "seed", start: position } },
      revision,
    );
    equal(
      failure.value.supportError.includes("FIXTURE_RESERVATION_CONFLICT"),
      true,
    );
    const cleanup = await call("cleanup", m.mutations.length - 1 - position);
    equal(
      cleanup.residuals.some((r: string) =>
        r.includes(`foreign:${type}:${id}`),
      ),
      true,
    );
    equal(await storage.read(row), foreignRow);
    equal(environment.offline.indexes.snapshotMap("LocalUnifiedIndex"), before);
  }
  const client = environment.ddbClient;
  client.middlewareStack.add(
    (_: any, context: any) => async (args: any) => {
      equal(args.input.ReturnConsumedCapacity, "TOTAL");
      if (context.commandName === "GetItemCommand")
        return {
          response: {},
          output: {
            ConsumedCapacity: { CapacityUnits: 2, Table: { CapacityUnits: 2 } },
            $metadata: { attempts: 1 },
          },
        };
      if (context.commandName === "BatchWriteItemCommand")
        return {
          response: {},
          output: {
            ConsumedCapacity: [
              { WriteCapacityUnits: 3, Table: { WriteCapacityUnits: 3 } },
            ],
            $metadata: { attempts: 1 },
          },
        };
      throw Object.assign(new Error("injected SDK failure"), {
        $metadata: { attempts: 2 },
      });
    },
    { step: "initialize", priority: "low", name: "capacityRehearsal" },
  );
  try {
    const measured = await measureNative(client, 10, async () => {
      await client.send(new GetItemCommand({ TableName: "unused", Key: {} }));
      await client.send(new BatchWriteItemCommand({ RequestItems: {} }));
      await client.send(new PutItemCommand({ TableName: "unused", Item: {} }));
    });
    equal(measured.work.readCapacity, 2);
    equal(measured.work.writeCapacity, 3);
    equal(measured.work.capacityResponses, 2);
    equal(measured.work.capacityUnavailable, 1);
    equal(measured.work.attempts, 4);
    equal(measured.work.failedRequests, 1);
    equal(measured.capacityMissingByCommand, { PutItemCommand: 1 });
  } finally {
    client.middlewareStack.remove("capacityRehearsal");
  }
  console.log(
    "Native safety: interrupted seed/mapping/locator/orphan, exact conflict, recovery/retry and capacity summation pass.",
  );
} finally {
  environment.restore();
}
