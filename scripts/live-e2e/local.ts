import { DEMO_HEALTH_EVENT } from "../../site/common/Constants";
import { ComparisonOperators } from "../../src/common/SearchTypes";
import { createDemoHealthHandler } from "../../site/api/healthPass";
import { readDemoListReadiness } from "../../site/api/readiness";
import { TypeInfoORMHealthMonitor } from "../../src/health/TypeInfoORMHealthMonitor";
import assert from "node:assert/strict";
import { verifyListReadiness } from "./readiness";
import { verifyReadinessRejections } from "./readinessTransport";
import {
  localFixture,
  localHealthStore,
} from "../../site/testing/drivers/localFixture";
import { ConfirmationReport, equal, rejects } from "../../site/testing/report";
import { fixtureManifest } from "../../site/testing/fixtures";
import { runConsumerScenarios } from "../../site/testing/scenarios";
import { isPrivateSupportEvent } from "../../site/testing/privateEvent";

const run = "e2e-0123456789abcdef01234567";
const report = new ConfirmationReport();
const m = fixtureManifest(run);
equal(m.rows.length, 542);
equal(
  new Set(m.rows.map((r) => JSON.stringify([r.type, r.item.id]))).size,
  m.rows.length,
);
await rejects(async () => fixtureManifest("prefix"), "INVALID_TEST_RUN");
equal(
  isPrivateSupportEvent({
    body: { voltraLiveE2E: { run } },
    requestContext: {},
  }),
  false,
);
equal(isPrivateSupportEvent({ voltraLiveE2E: { run }, rawPath: "/" }), false);
await report.scenario(
  "Local Health",
  "readiness rejects malformed list coverage",
  "Detect duplicate identities, short pages and unexpected rows in at most two RPC pages",
  verifyReadinessRejections,
);
const { orm, config } = await localFixture(run);
const { confirmScopedHealth } = await import("../../site/testing/scopedHealth");
await report.scenario(
  "Local Health",
  "real scoped monitor preview/apply",
  "Missing indexes detected and repaired using only the selected fixture",
  async () => {
    const row = m.rows.find(
      (r) => r.type === "CommunityPost" && r.item.id === m.id("p3"),
    )!;
    await orm.removeItemIndexes(row.type, row.item);
    try {
      return await confirmScopedHealth(
        config,
        await localHealthStore(),
        row.type,
        row.item.id,
      );
    } finally {
      await orm.reindexStoredItem(row.type, row.item.id);
    }
  },
);
await report.scenario(
  "Local Health",
  "scheduled pass repairs existing empty and partial identity partitions",
  "64 first-pass repairs, canonical snapshots and relationship survive sweep resumption and preview interleaving",
  async () => {
    const posts = m.rows
      .filter(({ type }) => type === "CommunityPost")
      .slice(0, 64);
    equal(posts.length, 64);
    const { orm, config, drivers } = await localFixture(run, {
      rows: [
        ...m.rows.filter(({ type }) => type === "Person" || type === "Car"),
        ...posts,
      ],
      edges: m.edges.filter(({ fromTypeName }) => fromTypeName === "Person"),
    });
    const person = m.rows.find((row) => row.type === "Person")!.item;
    const car = m.rows.find((row) => row.type === "Car")!.item;
    const sibling = { ...car, id: `${car.id}-sibling`, year: 2023 };
    const extra = {
      ...car,
      id: `${car.id}-another`,
      make: "Another make",
      year: 2024,
    };
    const store = await localHealthStore();
    const previewMonitor = new TypeInfoORMHealthMonitor({
      orm,
      store,
      maxCanonicalItemsPerRun: 25,
    });
    const carDriver = drivers.get("Car")!;
    await carDriver.createItem(sibling);
    await orm.indexItemIndexes("Car", sibling);
    await carDriver.createItem(extra);
    await orm.indexItemIndexes("Car", extra);
    try {
      await orm.removeItemIndexes("Car", car);
      await orm.removeItemIndexes("Person", person);
      for (const { type, item } of posts) {
        await orm.removeItemIndexes(type, item);
      }
      equal(
        (await orm.list("Car", { itemsPerPage: 2 }, ["id"])).items.map(
          (item) => item.id,
        ),
        [extra.id, sibling.id],
      );
      equal((await orm.list("Person", { itemsPerPage: 2 }, ["id"])).items, []);
      const damaged = await readDemoListReadiness(config);
      equal(
        damaged.map(({ sampled, memberships }) => [sampled, memberships]),
        [
          [1, 0],
          [3, 2],
        ],
      );
      const revision = "local";
      const transport = async (url: string, payload?: unknown[]) => {
        if (url.endsWith("/revision")) return { revision };
        assert.ok(payload && typeof payload[0] === "string");
        return orm.list(
          payload[0],
          payload[1] as Parameters<typeof orm.list>[1],
          payload[2] as string[],
        );
      };
      await assert.rejects(
        verifyListReadiness(
          { revision, samples: damaged },
          revision,
          transport,
        ),
        /missing identity membership/,
      );

      const originals = await Promise.all([
        drivers.get("Person")!.readItem(person.id),
        carDriver.readItem(car.id),
        carDriver.readItem(sibling.id),
      ]);
      const postDriver = drivers.get("CommunityPost")!;
      const originalPosts = await Promise.all(
        posts.map(({ item }) => postDriver.readItem(item.id)),
      );
      const invoke = () =>
        createDemoHealthHandler(config, store)(DEMO_HEALTH_EVENT);
      await rejects(
        () =>
          createDemoHealthHandler(
            config,
            store,
          )({ body: DEMO_HEALTH_EVENT, requestContext: {} }),
        "Expected the scheduled Voltra Health event",
      );
      let result = await invoke();
      equal(result.reindexedItemCount, 64);
      equal(result.continuation, true);
      const auditId = result.runId;
      const applyPosition = await previewMonitor.progress("apply");
      await previewMonitor.preview();
      equal(await previewMonitor.progress("apply"), applyPosition);
      let passes = 1;
      let repaired = result.reindexedItemCount;
      while (result.continuation && passes < 20) {
        result = await invoke();
        equal(result.runId, auditId);
        assert.ok(result.repairedCount + result.reindexedItemCount <= 64);
        repaired += result.reindexedItemCount;
        passes++;
      }
      equal(result.continuation, false);
      assert.ok(passes > 1, "Scheduled sweep must resume across invocations");
      equal(repaired, posts.length + 2);
      equal(
        (await orm.list("CommunityPost", { itemsPerPage: 64 }, ["id"])).items
          .map(({ id }) => id)
          .sort(),
        posts.map(({ item }) => item.id).sort(),
      );
      equal(
        await Promise.all(posts.map(({ item }) => postDriver.readItem(item.id))),
        originalPosts,
      );

      const healed = await readDemoListReadiness(config);
      equal(
        healed.map(({ sampled, memberships }) => [sampled, memberships]),
        [
          [1, 1],
          [3, 3],
        ],
      );
      await verifyListReadiness(
        { revision, samples: healed },
        revision,
        transport,
      );
      await assert.rejects(
        verifyListReadiness(
          {
            revision,
            samples: [healed[0], { ...healed[1], memberships: 1 }],
          },
          revision,
          transport,
        ),
        /Car: missing identity membership/,
      );
      const filter: Parameters<typeof orm.list>[1] = {
        itemsPerPage: 1,
        criteria: {
          fieldName: "make",
          operator: ComparisonOperators.EQUALS,
          value: car.make,
        },
      };
      const first = await orm.list("Car", filter, ["id"]);
      const second = await orm.list(
        "Car",
        { ...filter, cursor: first.cursor },
        ["id"],
      );
      equal(
        first.items.map((item) => item.id),
        [car.id],
      );
      equal(
        second.items.map((item) => item.id),
        [sibling.id],
      );
      equal(second.cursor, undefined);
      equal(
        (
          await orm.listRelatedItems(
            {
              relationshipItemOrigin: {
                fromTypeName: "Person",
                fromTypeFieldName: "car",
                fromTypePrimaryFieldValue: person.id,
              },
              itemsPerPage: 1,
            },
            ["id"],
          )
        ).items.map((item) => item.id),
        [car.id],
      );
      equal(
        await Promise.all([
          drivers.get("Person")!.readItem(person.id),
          carDriver.readItem(car.id),
          carDriver.readItem(sibling.id),
        ]),
        originals,
      );
      return { passes, repaired, samples: healed };
    } finally {
      await orm.delete("Car", sibling.id);
      await orm.delete("Car", extra.id);
    }
  },
);

const { mappedScalarScenario, rootFirstScalarScenario, planChangeScenario } =
  await import("../../site/testing/advancedScenarios");
await report.scenario(
  "Local mapping",
  "mapped scalar fields",
  "p0,p2,p4 through actual native memory contracts",
  () => mappedScalarScenario(config, run),
);
await report.scenario(
  "Local planner",
  "root-first fallback",
  "p0,p2,p4 without root exact capability",
  () => rootFirstScalarScenario(config, run),
);
await report.scenario(
  "Local planner",
  "position across plan changes",
  "p0,p2 then p4",
  () => planChangeScenario(config, run),
);
await runConsumerScenarios(orm, run, report);
const failure = new ConfirmationReport();
await failure.scenario(
  "Harness",
  "failures stay failures",
  "exact mismatch",
  async () => equal([1], [2]),
);
failure.skip("Harness", "required unavailable", "not live");
equal(failure.successful, false);
equal(
  failure.results.map((r) => r.status),
  ["FAIL", "SKIP"],
);
console.log(
  report.markdown({
    evidence: "LOCAL MEMORY REHEARSAL — no AWS requests",
    fixtures: m.rows.length,
    edges: m.edges.length,
  }),
);
if (!report.successful) process.exitCode = 1;
