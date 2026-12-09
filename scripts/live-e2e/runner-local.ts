import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { localEnvironment } from "../../site/testing/drivers/localEnvironment";
import { equal } from "../../site/testing/report";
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
  const response = await handler({
    httpMethod: init.method ?? "GET",
    path: url.pathname,
    requestContext: {},
    headers: init.headers ?? {},
    multiValueHeaders: {},
    body: init.body ?? "",
  });
  return new Response(response.body, {
    status: response.statusCode,
    headers: response.headers,
  });
}) as typeof fetch;
try {
  const { main } = await import("./run");
  await main({
    supportInvoker: (event) => handlePrivateSupport(event, revision),
    evidenceLabel: "LOCAL RUNNER/ROUTER/SDK DOUBLES — no cloud requests",
  });
  const report = JSON.parse(
    await fs.readFile(path.join(output, "report.json"), "utf8"),
  );
  if (process.env.VOLTRA_LOCAL_EXAMPLE && !fault) {
    const markdown = await fs.readFile(path.join(output, "report.md"), "utf8");
    await fs.writeFile(
      process.env.VOLTRA_LOCAL_EXAMPLE,
      "This is an offline rehearsal with SDK/HTTP doubles. It is not live AWS confirmation.\n\n" +
        markdown.trimEnd() +
        "\n",
    );
  }
  const failures = report.results.filter((r: any) => r.status !== "PASS");
  if (fault) {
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
  equal(report.metadata.cleanup, "complete");
  equal(environment.files.size, 0);
  equal(blockedHTTP, 0);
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
