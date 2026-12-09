import { fixtureManifest } from "../../site/testing/fixtures";
import { ConfirmationReport, equal } from "../../site/testing/report";
const run = "e2e-1123456789abcdef01234567",
  revision = "a".repeat(40),
  m = fixtureManifest(run);
const { localEnvironment } =
  await import("../../site/testing/drivers/localEnvironment");
const environment = await localEnvironment(run);
const { offline, files } = environment;
const { handlePrivateSupport } =
  await import("../../site/testing/drivers/nativeSupport");
const report = new ConfirmationReport();
const invoke = async (
  action: "seed" | "edges" | "diagnostics" | "cleanup",
  start = 0,
) => {
  const result: any = await handlePrivateSupport(
    { voltraLiveE2E: { run, revision, action, start } },
    revision,
  );
  if (result.value.supportError) throw new Error(result.value.supportError);
  return result.value;
};
const batches = async (action: "seed" | "edges") => {
  let start: number | undefined = 0;
  while (start !== undefined) start = (await invoke(action, start)).next;
};
const ambient = {
  id: "ambient-foreign",
  run: "foreign-run",
  title: "Foreign post",
  publishedAt: 99,
  active: true,
  catalogCode: "green",
};
const { FixtureStorage } =
  await import("../../site/testing/drivers/fixtureStorage");
const { TypeInfoORMService } =
  await import("../../src/api/ORM/TypeInfoORMService");
const { DEMO_ORM_CONFIG } = await import("../../site/api/routeMap");
await new FixtureStorage(environment.ddbClient).seed({
  type: "CommunityPost",
  item: ambient,
});
await new TypeInfoORMService({
  ...DEMO_ORM_CONFIG,
  observability: undefined,
}).indexItemIndexes("CommunityPost", ambient);
try {
  await batches("seed");
  await batches("edges");
  let start: number | undefined = 0;
  while (start !== undefined) {
    const result = await invoke("diagnostics", start);
    report.results.push(...result.results);
    const next = result.next;

    start = next;
  }
} finally {
  // Exercise the actual recovery entrypoint and preserve a deliberately foreign numeric zero.
  const receipts = offline.rows.get("Local-CommunityReceipt")!;
  const zero = receipts.get(JSON.stringify(0));
  receipts.set(JSON.stringify(0), { ...zero, run: "foreign-fixture" });
  let start: number | undefined = 0;
  const residuals: string[] = [];
  while (start !== undefined) {
    const result = await invoke("cleanup", start);
    residuals.push(...result.residuals);
    start = result.next;
  }
  equal(residuals, ["foreign:CommunityReceipt:0"]);
  equal(receipts.get(JSON.stringify(0)).run, "foreign-fixture");
  receipts.set(JSON.stringify(0), zero);
  const zeroPosition = [...m.rows]
    .reverse()
    .findIndex((row) => row.type === "CommunityReceipt" && row.item.id === 0);
  await invoke("cleanup", Math.floor(zeroPosition / 4) * 4);
  equal([...offline.rows].flatMap(([, rows]) => [...rows]).length, 1);
  equal(
    offline.rows.get("Local-CommunityPost")!.get(JSON.stringify(ambient.id)),
    ambient,
  );
  equal(files.size, 0);
  environment.restore();
}
console.log(
  report.markdown({
    evidence: "LOCAL SDK DOUBLE — no AWS/S3/HTTP requests",
    commands: offline.calls(),
    cloudOnly:
      "Actual deployed transport/IAM, native cloud costs and real S3 persistence",
  }),
);
if (!report.successful) process.exitCode = 1;
