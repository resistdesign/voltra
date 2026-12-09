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
