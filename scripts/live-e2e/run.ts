import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
import type { SupportRequest } from "../../site/testing/privateEvent";
import { randomBytes } from "node:crypto";
import { TypeInfoORMClient } from "../../src/app/utils/TypeInfoORMClient";
import {
  sendServiceRequest,
  type ServiceConfig,
} from "../../src/app/utils/Service";
import type { TypeInfoORMAPIRoutePaths } from "../../src/common/TypeInfoORM";
import { fixtureManifest, LIVE_LIMITS } from "../../site/testing/fixtures";
import { ConfirmationReport, equal } from "../../site/testing/report";
import { runConsumerScenarios } from "../../site/testing/scenarios";
import type { NativeWork } from "../../site/testing/drivers/fixtureStorage";

const exec = promisify(execFile),
  report = new ConfirmationReport();
export async function main(
  dependencies: {
    supportInvoker?: (event: SupportRequest) => Promise<any>;
    evidenceLabel?: string;
  } = {},
) {
  const expectedRevision = process.env.VOLTRA_REVISION ?? "";
  const functionName = process.env.VOLTRA_API_FUNCTION ?? "";
  const run =
    process.env.VOLTRA_TEST_RUN ?? `e2e-${randomBytes(12).toString("hex")}`;
  const m = fixtureManifest(run);
  const output = process.env.VOLTRA_REPORT_DIR ?? "live-e2e-results";
  const origin = new URL(
    process.env.DEMO_API_ORIGIN ?? "https://api.voltra.app",
  );
  const appOrigin = new URL(
    process.env.DEMO_APP_ORIGIN ?? "https://docs.voltra.app",
  );
  if (
    origin.protocol !== "https:" ||
    origin.pathname !== "/" ||
    origin.username ||
    origin.password
  )
    throw new Error(
      "Use an explicit HTTPS API origin without credentials or a path",
    );
  if (!/^[a-f0-9]{40}$/.test(expectedRevision) || !functionName)
    throw new Error(
      "VOLTRA_REVISION (full deployed SHA) and VOLTRA_API_FUNCTION are required; no deployment is performed",
    );
  const recovery = process.argv.includes("--cleanup");
  if (recovery && !process.env.VOLTRA_TEST_RUN)
    throw new Error("Recovery requires the exact original VOLTRA_TEST_RUN");
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "voltra-confirmation-"));
  await fs.mkdir(output, { recursive: true });
  await fs.writeFile(
    path.join(output, "run.json"),
    JSON.stringify(
      {
        run,
        expectedRevision,
        functionName,
        api: origin.origin,
        fixtureCount: m.rows.length,
        edgeCount: m.edges.length,
        startedAt: new Date().toISOString(),
      },
      null,
      2,
    ),
  );
  let httpRequests = 0,
    privateInvocations = 0,
    cleanup = "not started",
    ready = false,
    seeded = false;
  const native: NativeWork = {
    requests: 0,
    attempts: 0,
    reads: 0,
    writes: 0,
    scans: 0,
    rows: 0,
    elapsedMs: 0,
  };
  const workByAction: Record<string, NativeWork> = {};
  const runtimeDeadline = report.startedAt + LIVE_LIMITS.runtimeMs;
  let cleanupDeadline = Infinity;
  const requestTimeout = () =>
    Math.max(
      1,
      Math.min(
        LIVE_LIMITS.requestMs,
        (cleanupDeadline === Infinity
          ? runtimeDeadline - LIVE_LIMITS.cleanupMs
          : cleanupDeadline) - Date.now(),
      ),
    );
  let smallNativeWork: NativeWork | undefined;
  function withinBudget() {
    if (cleanupDeadline !== Infinity) {
      if (Date.now() > cleanupDeadline) throw new Error("CLEANUP_TIME_BUDGET");
    } else if (
      Date.now() - report.startedAt >
      LIVE_LIMITS.runtimeMs - LIVE_LIMITS.cleanupMs
    )
      throw new Error("SUITE_TIME_BUDGET");
    const reserveRequests =
      cleanupDeadline === Infinity ? LIVE_LIMITS.cleanupRequests : 0;
    const reserveNative =
      cleanupDeadline === Infinity ? LIVE_LIMITS.cleanupNativeRequests : 0;
    if (
      httpRequests + privateInvocations >=
        LIVE_LIMITS.requests - reserveRequests ||
      native.requests >= LIVE_LIMITS.nativeRequests - reserveNative
    )
      throw new Error("RUN_REQUEST_BUDGET");
  }
  const config: ServiceConfig = {
    protocol: "https",
    domain: origin.hostname,
    port: origin.port ? Number(origin.port) : undefined,
    basePath: "/db",
  };
  class BoundedClient extends TypeInfoORMClient {
    protected override makeRequest = async (
      route: TypeInfoORMAPIRoutePaths,
      args: any[],
    ) => {
      withinBudget();
      httpRequests++;
      const cleaned = [...args];
      while (cleaned.at(-1) === undefined && cleaned.length) cleaned.pop();
      return sendServiceRequest(config, route, cleaned, {
        signal: AbortSignal.timeout(requestTimeout()),
      });
    };
  }
  const api = new BoundedClient(config);
  async function http(url: string, init?: RequestInit) {
    withinBudget();
    httpRequests++;
    return fetch(url, {
      ...init,
      signal: AbortSignal.timeout(requestTimeout()),
      redirect: "error",
    });
  }
  async function mcp(
    endpoint: string,
    method: string,
    name?: string,
    args: Record<string, unknown> = {},
    expectedStatus = 200,
  ) {
    const meta = {
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientInfo": {
        name: "VoltraConfirmation",
        version: "1.0.0",
      },
      "io.modelcontextprotocol/clientCapabilities": {},
    };
    const response = await http(`${origin.origin}/${endpoint}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": "2026-07-28",
        "Mcp-Method": method,
        ...(name ? { "Mcp-Name": name } : {}),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method,
        params: { ...(name ? { name, arguments: args } : {}), _meta: meta },
      }),
    });
    equal(response.status, expectedStatus);
    const text = await response.text();
    if (expectedStatus === 404)
      return { httpStatus: 404, reason: "Named tool unavailable" };
    return text.startsWith("data:") || text.startsWith("event:")
      ? JSON.parse(
          text
            .split("\n")
            .find((l) => l.startsWith("data:"))!
            .slice(5),
        )
      : JSON.parse(text);
  }
  async function support(
    action: "seed" | "edges" | "diagnostics" | "cleanup",
    start = 0,
  ) {
    withinBudget();
    const actionDeadline =
      cleanupDeadline === Infinity
        ? runtimeDeadline - LIVE_LIMITS.cleanupMs
        : cleanupDeadline;
    if (actionDeadline - Date.now() < 40000)
      throw new Error("PRIVATE_ACTION_TIME_RESERVE");
    const actionCeiling = action === "diagnostics" ? 12000 : 2000;
    const reserve =
      cleanupDeadline === Infinity ? LIVE_LIMITS.cleanupNativeRequests : 0;
    if (
      native.requests + actionCeiling >
      LIVE_LIMITS.nativeRequests - reserve
    ) {
      throw new Error("NATIVE_ACTION_RESERVE_BUDGET");
    }
    privateInvocations++;
    const payloadPath = path.join(dir, "payload.json"),
      responsePath = path.join(dir, "response.json");
    await fs.writeFile(
      payloadPath,
      JSON.stringify({
        voltraLiveE2E: { revision: expectedRevision, run, action, start },
      }),
    );
    // Use the existing AWS CLI/IAM path; credentials never enter files, arguments or reports.
    let result: any;
    if (dependencies.supportInvoker) {
      result = await dependencies.supportInvoker({
        voltraLiveE2E: { revision: expectedRevision, run, action, start },
      });
    } else {
      const { stdout } = await exec(
        "aws",
        [
          "lambda",
          "invoke",
          "--function-name",
          functionName,
          "--cli-binary-format",
          "raw-in-base64-out",
          "--payload",
          `fileb://${payloadPath}`,
          "--cli-connect-timeout",
          "5",
          "--cli-read-timeout",
          "35",
          responsePath,
        ],
        {
          timeout: 40000,
          maxBuffer: 1024 * 1024,
          env: { ...process.env, AWS_MAX_ATTEMPTS: "1", AWS_PAGER: "" },
        },
      );
      const metadata = JSON.parse(stdout),
        response = JSON.parse(await fs.readFile(responsePath, "utf8"));
      if (metadata.FunctionError || response.statusCode !== 200)
        throw new Error(
          `Private ${action} failed: ${response.errorType ?? "unexpected response"}; inspect Lambda evidence without logging credentials`,
        );
      result = JSON.parse(response.body);
    }
    workByAction[action] ??= {
      requests: 0,
      attempts: 0,
      reads: 0,
      writes: 0,
      scans: 0,
      rows: 0,
      elapsedMs: 0,
    };
    for (const key of Object.keys(native) as (keyof NativeWork)[]) {
      native[key] += result.work[key];
      workByAction[action][key] += result.work[key];
    }
    if (result.value?.supportError)
      throw new Error(`Private ${action}: ${result.value.supportError}`);
    return { ...result.value, work: result.work };
  }
  async function batches(action: "seed" | "edges" | "cleanup") {
    let start: number | undefined = 0,
      count = 0;
    const residuals: string[] = [];
    while (start !== undefined) {
      const result = await support(action, start);
      count += result.count;
      residuals.push(...(result.residuals ?? []));
      if (action === "seed" && result.next === 20) {
        const baseline = await support("diagnostics", 0);
        smallNativeWork = baseline.work;
        report.results.push(
          ...baseline.results.map((r: any) => ({
            ...r,
            name: `${r.name} (small baseline with three unrelated roots)`,
          })),
        );
      }
      if (result.next !== undefined && result.next <= start)
        throw new Error("NON_ADVANCING_FIXTURE_BATCH");
      start = result.next;
    }
    if (residuals.length)
      throw new Error(
        `Residual resources/foreign conflicts: ${residuals.join(",")}`,
      );
    return count;
  }
  try {
    await report.scenario(
      "Readiness",
      "actual deployed API and app revision",
      `${expectedRevision}; API contract set-orm-v3-authority-locator`,
      async () => {
        for (
          let attempt = 1;
          attempt <= LIVE_LIMITS.readinessAttempts;
          attempt++
        ) {
          try {
            const response = await http(`${origin.origin}/revision`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: "[]",
            });
            if (!response.ok) throw new Error("READINESS_API_UNAVAILABLE");
            const revision = await response.json();
            equal(revision.revision, expectedRevision);
            equal(revision.contract, "set-orm-v3-authority-locator");
            const app = await http(
              `${appOrigin.origin}/revision.json?revision=${expectedRevision}`,
            );
            if (!app.ok) throw new Error("READINESS_APP_UNAVAILABLE");
            equal((await app.json()).revision, expectedRevision);
            ready = true;
            return {
              revision: revision.revision,
              contract: revision.contract,
              attempts: attempt,
            };
          } catch (error) {
            if (attempt === LIVE_LIMITS.readinessAttempts) throw error;
            await new Promise((resolve) => setTimeout(resolve, 5000));
          }
        }
      },
    );
    if (!ready)
      throw new Error("READINESS_BLOCKER: fixture mutations were not started");
    if (!recovery) {
      seeded = true; // A partial/failed seed must still enter finally teardown.
      const before = report.results.length;
      await report.scenario(
        "Fixtures",
        "conditional canonical seed and native relationships",
        `${m.rows.length} records and ${m.edges.length} edges, exact manifest only`,
        async () => {
          equal(await batches("seed"), m.rows.length);
          equal(await batches("edges"), m.edges.length);
          return { records: m.rows.length, edges: m.edges.length };
        },
      );
      if (report.results[before].status !== "PASS")
        throw new Error("FIXTURE_PREPARATION_BLOCKER");
      await report.scenario(
        "Native support",
        "IAM-protected deployed diagnostics",
        "Actual DynamoDB/Health lifecycle diagnostics return independent PASS results",
        async () => {
          let start: number | undefined = 0,
            total = 0;
          const results = [];
          while (start !== undefined) {
            const result = await support("diagnostics", start);
            if (!result.results?.length)
              throw new Error("MISSING_REQUIRED_NATIVE_SCENARIO");
            results.push(...result.results);
            total += result.results.length;
            if (start === 0)
              await report.scenario(
                "Performance",
                "controlled small/large native work comparison",
                "Growing from 3 to 520 unrelated roots changes selective read count by at most 5, no writes/scans",
                async () => {
                  if (!smallNativeWork)
                    throw new Error("MISSING_SMALL_NATIVE_BASELINE");
                  equal(result.work.writes, 0);
                  equal(result.work.scans, 0);
                  if (result.work.reads > smallNativeWork.reads + 5)
                    throw new Error(
                      `UNRELATED_ROOT_WORK_GROWTH:${smallNativeWork.reads}->${result.work.reads}`,
                    );
                  return {
                    small: smallNativeWork.reads,
                    large: result.work.reads,
                    largeUnrelatedRoots: 520,
                  };
                },
              );
            if (result.next !== undefined && result.next <= start)
              throw new Error("NON_ADVANCING_DIAGNOSTICS");
            start = result.next;
          }
          report.results.push(...results);
          if (results.some((r: any) => r.status !== "PASS"))
            throw new Error("REQUIRED_NATIVE_SCENARIO_FAILURE");
          return { scenarios: total };
        },
      );
      await runConsumerScenarios(api, run, report);
      await report.scenario(
        "Integration",
        "public hello and HTTP cannot invoke private helper",
        "hello response; missing public helper route returns 404",
        async () => {
          equal(
            await (
              await http(`${origin.origin}/hello`, {
                method: "POST",
                body: "[]",
                headers: { "content-type": "application/json" },
              })
            ).json(),
            "UPDATES! :D",
          );
          const response = await http(`${origin.origin}/voltraLiveE2E`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              voltraLiveE2E: {
                revision: expectedRevision,
                run,
                action: "cleanup",
              },
            }),
          });
          equal(response.status, 404);
          return { privateRouteHTTP: 404 };
        },
      );
      await report.scenario(
        "Security",
        "protected route rejects anonymous/forged identity",
        "401 for no token and forged bearer token",
        async () => {
          for (const authorization of [undefined, "Bearer forged-test-token"]) {
            const response = await http(
              `${origin.origin}/confirmation-protected`,
              {
                method: "POST",
                headers: {
                  "content-type": "application/json",
                  ...(authorization ? { authorization } : {}),
                },
                body: "[]",
              },
            );
            equal(response.status, 401);
          }
          return { anonymous: 401, forgedBearer: 401 };
        },
      );
      for (const endpoint of ["mcp", "health-mcp"])
        await report.scenario(
          "Integration",
          `${endpoint} tool discovery`,
          endpoint === "mcp"
            ? "Exactly three read-only tools"
            : "Public preview tools; no apply repair tool",
          async () => {
            const data = await mcp(endpoint, "tools/list");
            const tools = data.result?.tools;
            if (!Array.isArray(tools) || !tools.length)
              throw new Error("MISSING_MCP_TOOLS");
            if (endpoint === "mcp") {
              equal(tools.length, 3);
              for (const tool of tools)
                equal(tool.annotations?.readOnlyHint, true);
            } else if (tools.some((t: any) => /repair/i.test(t.name)))
              throw new Error("PUBLIC_HEALTH_REPAIR_EXPOSED");
            return tools.map((t: any) => t.name);
          },
        );
      await report.scenario(
        "Integration",
        "read-only MCP known synthetic Person",
        "Exact safe Person projection; no email/phone or undeclared values",
        async () => {
          const data = await mcp("mcp", "tools/call", "getPerson", {
            id: m.id("mcp-person"),
          });
          if (data.error || data.result?.isError)
            throw new Error("MCP_GET_PERSON_FAILED");
          const result =
            data.result?.structuredContent ??
            JSON.parse(data.result?.content?.[0]?.text);
          equal(result, {
            id: m.id("mcp-person"),
            firstName: "Synthetic",
            lastName: "Example",
            age: 18,
            dietaryRestrictions: "None",
            likesCheese: false,
          });
          return { id: result.id, fields: Object.keys(result).sort() };
        },
      );
      await report.scenario(
        "Security",
        "public Health cannot invoke apply tool",
        "Named healthRepair tool is unavailable (404); discovery exposes preview only",
        async () => {
          const data = await mcp(
            "health-mcp",
            "tools/call",
            "healthRepair",
            {},
            404,
          );
          equal(data.httpStatus, 404);
          return { status: 404, tool: "healthRepair unavailable" };
        },
      );
    }
  } catch (error) {
    await report.scenario(
      "Execution",
      "suite completed",
      "No blocker or unhandled failure",
      async () => {
        throw error;
      },
    );
  } finally {
    if (ready && (seeded || recovery)) {
      cleanupDeadline = Math.min(
        runtimeDeadline,
        Date.now() + LIVE_LIMITS.cleanupMs,
      );
      // Cleanup has its own reserved request/work allowance even after execution budget exhaustion.
      await report.scenario(
        "Cleanup",
        "exact manifest teardown",
        "All owned canonical rows removed; native incident/index cleanup; tombstones retained",
        async () => {
          const count = await batches("cleanup");
          cleanup = "complete";
          return {
            recordsChecked: count,
            retained:
              "versioned authority tombstones; ordinary Health telemetry retention",
          };
        },
      );
      if (cleanup !== "complete")
        cleanup = `FAILED — recover with VOLTRA_TEST_RUN=${run} yarn test:live --cleanup`;
    } else cleanup = "No mutation started; readiness blocked";
    const metadata = {
      evidence:
        dependencies.evidenceLabel ??
        "LIVE cloud requests (required SKIP is failure)",
      revision: expectedRevision,
      api: origin.origin,
      app: appOrigin.origin,
      backend: "DynamoDB + API Gateway + Lambda",
      run,
      fixtures: m.rows.length,
      edges: m.edges.length,
      httpRequests,
      privateInvocations,
      nativeWork: native,
      workByAction,
      nativeWorkScope:
        "IAM support only; public RPC backend IO is not observable",
      limits: LIVE_LIMITS,
      cleanup,
    };
    const markdown = report.markdown(metadata);
    console.log(markdown);
    await fs.writeFile(path.join(output, "report.md"), markdown);
    await fs.writeFile(
      path.join(output, "report.json"),
      JSON.stringify(
        {
          metadata,
          results: report.results,
          durationMs: Date.now() - report.startedAt,
        },
        null,
        2,
      ),
    );
    if (process.env.GITHUB_STEP_SUMMARY)
      await fs.appendFile(process.env.GITHUB_STEP_SUMMARY, markdown);
    await fs.rm(dir, { recursive: true, force: true });
    if (!report.successful) process.exitCode = 1;
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await main().catch(async (error) => {
    await report.scenario(
      "Readiness",
      "runner configuration",
      "Explicit deployed SHA, function name and valid manifest",
      async () => {
        throw error;
      },
    );
    const markdown = report.markdown({
      evidence: "BLOCKED — startup failed; no live confirmation",
    });
    console.log(markdown);
    const output = process.env.VOLTRA_REPORT_DIR ?? "live-e2e-results";
    await fs.mkdir(output, { recursive: true });
    await fs.writeFile(path.join(output, "report.md"), markdown);
    if (process.env.GITHUB_STEP_SUMMARY)
      await fs.appendFile(process.env.GITHUB_STEP_SUMMARY, markdown);
    process.exitCode = 1;
  });
