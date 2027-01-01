import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { localEnvironment } from "../../site/testing/drivers/localEnvironment";
import { equal } from "../../site/testing/report";
import { verifyDemoRouting } from "./routing-local";
const run = "e2e-2123456789abcdef01234567",
  revision = "a".repeat(40);
const output = await fs.mkdtemp(path.join(os.tmpdir(), "voltra-runner-local-"));
process.env.VOLTRA_TEST_RUN = run;
process.env.VOLTRA_REVISION = revision;
process.env.VOLTRA_API_FUNCTION = "offline-function";
process.env.VOLTRA_REPORT_DIR = output;
process.env.DEMO_API_ORIGIN = "https://api.example.invalid";
process.env.DEMO_APP_ORIGIN = "https://app.example.invalid";
const environment = await localEnvironment(run);
const { handlePrivateSupport } =
  await import("../../site/testing/drivers/nativeSupport");
const { handler } = await import("../../site/api/index");
let blockedHTTP = 0,
  injectedFailure = false;
const fault = process.argv.includes("--transport-failure");
const accepted = process.argv.includes("--accepted-negative");
const committed = process.argv.includes("--committed-error");
const diagnosticFault = process.argv.includes("--diagnostic-failure");
const slow = process.argv.includes("--slow");
const deadlineFailure = process.argv.includes("--cleanup-deadline");
const testDeadline = process.argv.includes("--test-deadline");
const wrongID = process.argv.includes("--wrong-id");
const interrupted = process.argv.includes("--cleanup-interruption");
let clock = Date.now(),
  cleanupCalls = 0;
const { FixtureStorage } =
  await import("../../site/testing/drivers/fixtureStorage");
const { TypeInfoORMService } =
  await import("../../src/api/ORM/TypeInfoORMService");
const { DEMO_ORM_CONFIG } = await import("../../site/api/routeMap");
const storage = new FixtureStorage(environment.ddbClient),
  orm = new TypeInfoORMService({
    ...DEMO_ORM_CONFIG,
    observability: undefined,
  });
globalThis.fetch = (async (input: any, init: RequestInit = {}) => {
  const url = new URL(String(input));
  if (url.hostname.endsWith("amazonaws.com"))
    return environment.fileFetch(input, init);
  if (
    url.hostname === "app.example.invalid" ||
    (url.hostname === "api.example.invalid" && url.pathname === "/revision")
  )
    return new Response(
      JSON.stringify({ revision, contract: "set-orm-v3-authority-locator" }),
    );
  if (url.hostname !== "api.example.invalid") {
    blockedHTTP++;
    throw new Error("UNEXPECTED_LOCAL_HTTP");
  }
  if (fault && !injectedFailure && url.pathname === "/db/read") {
    injectedFailure = true;
    throw new Error("INJECTED_LOCAL_TRANSPORT_FAILURE");
  }
  if (accepted && url.pathname === "/db/create") {
    const [type, item] = JSON.parse(String(init.body));
    if (
      String(item.id).endsWith("/invalid") ||
      String(item.id).endsWith("/deny")
    ) {
      // Deliberately reproduce a validation/denial regression that really writes canonical AND indexes.
      await storage.seed({ type, item });
      await orm.indexItemIndexes(type, item);
      return new Response(JSON.stringify(item.id), { status: 200 });
    }
  }
  const response = await handler({
    httpMethod: init.method ?? "GET",
    path: url.pathname,
    requestContext: {},
    headers: init.headers ?? {},
    multiValueHeaders: {},
    body: init.body ?? "",
  });
  if (committed && !injectedFailure && url.pathname === "/db/update") {
    injectedFailure = true;
    throw new Error("INJECTED_LOCAL_TRANSPORT_FAILURE_AFTER_COMMIT");
  }
  if (
    wrongID &&
    url.pathname === "/db/create" &&
    JSON.parse(String(init.body))[1]?.id === `${run}/p0`
  )
    return new Response(JSON.stringify(`${run}/unknown-returned-id`), {
      status: 200,
    });
  return new Response(response.body, {
    status: response.statusCode,
    headers: response.headers,
  });
}) as typeof fetch;
try {
  if (process.argv.length === 2) {
    Object.assign(globalThis, { __VOLTRA_DEPLOYED_REVISION__: revision });
    await verifyDemoRouting(handler, revision, run);
    console.log("LOCAL demo routing: HTTP, IAM-only envelopes, isolation and failure response verified.");
  }
  const { main } = await import("./run");
  await main({
    supportInvoker: async (event) => {
      const { action, start } = event.voltraLiveE2E;
      if (diagnosticFault && action === "diagnostics" && start === 3)
        throw new Error("INJECTED_DIAGNOSTIC_RESPONSE_LOSS");
      const result = await handlePrivateSupport(event, revision);
      if (slow) clock += action === "cleanup" ? 15000 : 10000;
      if (deadlineFailure && action === "cleanup") clock += 90000;
      if (testDeadline && action === "diagnostics" && start === 3)
        clock += 26 * 60000;
      if (interrupted && action === "cleanup" && ++cleanupCalls === 2)
        throw new Error("INJECTED_CLEANUP_RESPONSE_LOSS_AFTER_COMMIT");
      return result;
    },
    now: slow || deadlineFailure || testDeadline ? () => clock : undefined,
    evidenceLabel: "LOCAL RUNNER/ROUTER/SDK DOUBLES — no cloud requests",
  });
  const report = JSON.parse(
    await fs.readFile(path.join(output, "report.json"), "utf8"),
  );
  if (
    process.env.VOLTRA_LOCAL_EXAMPLE &&
    ![
      fault,
      accepted,
      committed,
      diagnosticFault,
      slow,
      interrupted,
      deadlineFailure,
      testDeadline,
      wrongID,
    ].some(Boolean)
  ) {
    const markdown = await fs.readFile(path.join(output, "report.md"), "utf8");
    await fs.writeFile(
      process.env.VOLTRA_LOCAL_EXAMPLE,
      "This is an offline rehearsal with SDK/HTTP doubles. It is not live AWS confirmation.\n\n" +
        markdown.trimEnd() +
        "\n",
    );
  }
  if (
    ![
      fault,
      accepted,
      committed,
      diagnosticFault,
      slow,
      interrupted,
      deadlineFailure,
      testDeadline,
      wrongID,
    ].some(Boolean)
  ) {
    const groups: Record<string, { records: number; jsonBytes: number }> = {};
    for (const row of environment.offline.indexes.snapshot(
      "LocalUnifiedIndex",
    )) {
      const kind = String(row.kind ?? "unknown");
      groups[kind] ??= { records: 0, jsonBytes: 0 };
      groups[kind].records++;
      groups[kind].jsonBytes += Buffer.byteLength(JSON.stringify(row));
    }
    for (const kind of ["st", "sr", "fl", "fe", "ft", "fp"])
      equal(groups[kind]?.records ?? 0, 0);
    equal(
      environment.offline.indexes
        .snapshot("LocalUnifiedIndex")
        .some((row) => row.kind === "re" && (row.active || row.pending)),
      false,
    );
    const retained = {
      indexByKind: groups,
      health: {
        records: environment.offline.rows.get("LocalHealth")?.size ?? 0,
        jsonBytes: Buffer.byteLength(
          JSON.stringify([
            ...(environment.offline.rows.get("LocalHealth")?.values() ?? []),
          ]),
        ),
      },
    };
    console.log("OFFLINE_RETAINED " + JSON.stringify(retained));
    if (process.env.VOLTRA_LOCAL_EXAMPLE)
      await fs.appendFile(
        process.env.VOLTRA_LOCAL_EXAMPLE,
        "\nOffline retained storage proxy (serialized JSON bytes, not billed storage):\n\n```json\n" +
          JSON.stringify(retained, null, 2) +
          "\n```\n",
      );
  }
  const failures = report.results.filter((r: any) => r.status !== "PASS");
  if (
    accepted ||
    committed ||
    diagnosticFault ||
    interrupted ||
    deadlineFailure ||
    testDeadline ||
    wrongID
  ) {
    equal(process.exitCode, 1);
    process.exitCode = 0;
    if (accepted)
      equal(
        failures.map((r: any) => r.name),
        [
          "missing required and invalid literal/array/range",
          "large identity pages and broad scalar source",
          "type operations and unknown type",
          "negative mutation targets remain absent",
        ],
      );
    if (
      committed &&
      !failures.some((r: any) => r.observed.includes("AFTER_COMMIT"))
    )
      throw new Error("MISSING_COMMITTED_ERROR");
    if (committed || wrongID) {
      equal(
        report.results.some((r: any) => r.status === "BLOCKED"),
        true,
      );
      equal(
        report.results
          .filter((r: any) =>
            r.observed.includes("MUTATIONS_STOPPED_AFTER_AMBIGUOUS_FAILURE"),
          )
          .every((r: any) => r.status === "BLOCKED"),
        true,
      );
    }
    if (diagnosticFault) {
      equal(
        report.results.filter(
          (r: any) => r.group === "Performance" && r.status === "PASS",
        ).length >= 3,
        true,
      );
      equal(report.metadata.phase.diagnostics.unknownInvocations, 1);
      equal(report.metadata.cleanup, "complete");
    }
    if (testDeadline) {
      equal(report.metadata.cleanup, "complete");
      equal(
        failures.some((r: any) => r.observed.includes("TIME_BUDGET")),
        true,
      );
    }
    if (wrongID) {
      equal(
        failures.some((r: any) => r.observed.includes("UNIDENTIFIABLE")),
        true,
      );
      equal(report.metadata.cleanup.startsWith("FAILED"), true);
    }
    if (interrupted || deadlineFailure) {
      equal(report.metadata.cleanup.startsWith("FAILED"), true);
      const progress = JSON.parse(
        await fs.readFile(path.join(output, "progress.json"), "utf8"),
      );
      equal(
        progress.recovery,
        [
          "AWS_STACK_NAME='<deployed-stack-name>'",
          "VOLTRA_HEALTH_PAUSED_AT='<confirmed-UTC-timestamp>'",
          `VOLTRA_REVISION=${revision}`,
          "VOLTRA_API_FUNCTION='<original-function-from-run.json>'",
          `VOLTRA_TEST_RUN=${run}`,
          "yarn test:live --cleanup",
        ].join(" "),
      );
      equal(progress.cleanup, report.metadata.cleanup);
      equal(progress.recoveryPrerequisites.includes("wait 12 minutes"), true);
      equal(
        report.metadata.cleanup.includes(progress.recoveryPrerequisites),
        true,
      );
      equal(report.metadata.cleanup.endsWith(progress.recovery), true);
      equal(
        report.metadata.recoveryPositions.some((p: string) =>
          p.includes(deadlineFailure ? "unvisited" : "ambiguous"),
        ),
        true,
      );
      // Resume the exact original inventory through the real private adapter, not a success stub.
      let position: number | undefined = 0;
      while (position !== undefined) {
        const result = await handlePrivateSupport(
          {
            voltraLiveE2E: {
              run,
              revision,
              action: "cleanup",
              start: position,
            },
          },
          revision,
        );
        equal(result.value.residuals, []);
        position = result.value.next;
      }
    }
  } else if (fault) {
    equal(
      failures.map((r: any) => r.name),
      ["exact projection and persisted values"],
    );
    if (!failures[0].observed.includes("INJECTED_LOCAL_TRANSPORT_FAILURE"))
      throw new Error("MISSING_FAILURE_DIAGNOSTIC");
    equal(process.exitCode, 1);
    process.exitCode = 0;
    console.log(
      "LOCAL failure-path harness: nonzero failure preserved and complete finally cleanup verified.",
    );
  } else
    equal(
      failures.map((r: any) => ({ name: r.name, observed: r.observed })),
      [],
    );
  if (!interrupted && !deadlineFailure && !wrongID)
    equal(report.metadata.cleanup, "complete");
  if (slow) {
    equal(report.metadata.phase.cleanup.invocations < 60, true);
    equal(report.metadata.clientElapsedMs > 600000, true);
  }
  equal(environment.files.size, 0);
  equal(blockedHTTP, 0);
  for (const type of ["CommunityPost", "CommunityRestricted"]) {
    const id = `${run}/${type === "CommunityPost" ? "invalid" : "deny"}`;
    const fields =
      await DEMO_ORM_CONFIG.indexing!.backend.values.documents!.get(id, type);
    equal(!!fields && Object.keys(fields).length > 0, false);
  }
  equal(
    [...environment.offline.rows]
      .filter(([name]) => name !== "LocalHealth")
      .flatMap(([, rows]) => [...rows]).length,
    0,
  );
} finally {
  environment.restore();
  await fs.rm(output, { recursive: true, force: true });
}
