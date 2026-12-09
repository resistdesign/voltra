import { isDeepStrictEqual, inspect } from "node:util";

export type ScenarioResult = {
  group: string;
  name: string;
  status: "PASS" | "FAIL" | "SKIP" | "BLOCKED";
  expected: string;
  observed: string;
  durationMs: number;
};

/** Signals that the runner stopped before a required operation could execute. */
export class BlockedScenarioError extends Error {}

/** Collect safe synthetic evidence; assertions are never retried. */
export class ConfirmationReport {
  results: ScenarioResult[] = [];
  startedAt = Date.now();
  async scenario(
    group: string,
    name: string,
    expected: string,
    run: () => Promise<unknown>,
  ) {
    const start = Date.now();
    try {
      const observed = await run();
      this.results.push({
        group,
        name,
        expected,
        observed: format(observed ?? "Matched expectation"),
        status: "PASS",
        durationMs: Date.now() - start,
      });
    } catch (error) {
      this.results.push({
        group,
        name,
        expected,
        observed: format(error),
        status: error instanceof BlockedScenarioError ? "BLOCKED" : "FAIL",
        durationMs: Date.now() - start,
      });
    }
  }
  skip(group: string, name: string, reason: string) {
    this.results.push({
      group,
      name,
      expected: "Required live evidence",
      observed: reason,
      status: "SKIP",
      durationMs: 0,
    });
  }
  get successful() {
    return (
      this.results.length > 0 && this.results.every((r) => r.status === "PASS")
    );
  }
  markdown(metadata: Record<string, unknown>) {
    const safe = (v: string) =>
      v.replaceAll("|", "\\|").replaceAll("\n", " ").replaceAll("<", "&lt;");
    return [
      "# Voltra cloud confirmation",
      "",
      ...Object.entries(metadata).map(
        ([k, v]) => `- **${k}:** ${safe(format(v))}`,
      ),
      `- **Duration:** ${Date.now() - this.startedAt} ms`,
      `- **Totals:** ${this.results.filter((r) => r.status === "PASS").length} PASS, ${this.results.filter((r) => r.status === "FAIL").length} FAIL, ${this.results.filter((r) => r.status === "SKIP").length} SKIP, ${this.results.filter((r) => r.status === "BLOCKED").length} BLOCKED`,
      "",
      ...[...new Set(this.results.map((r) => r.group))].flatMap((group) => [
        `## ${safe(group)}`,
        "",
        "| Scenario | Result | Expected | Observed | ms |",
        "|---|---|---|---|---:|",
        ...this.results
          .filter((r) => r.group === group)
          .map(
            (r) =>
              `| ${safe(r.name)} | ${r.status} | ${safe(r.expected)} | ${safe(r.observed)} | ${r.durationMs} |`,
          ),
        "",
      ]),
      "",
    ].join("\n");
  }
}
export const format = (value: unknown) =>
  inspect(
    value instanceof Error
      ? {
          name: value.name,
          message: value.message,
          ...("code" in value ? { code: value.code } : {}),
        }
      : value,
    { depth: 5, maxArrayLength: 20, breakLength: Infinity },
  ).slice(0, 1800);
export function equal(actual: unknown, expected: unknown) {
  if (!isDeepStrictEqual(actual, expected))
    throw new Error(`Expected ${format(expected)}; observed ${format(actual)}`);
}
export async function rejects(
  run: () => Promise<unknown>,
  expectedCode: string,
) {
  try {
    await run();
  } catch (error) {
    if (error instanceof BlockedScenarioError) throw error;
    // Compare stable codes, never accept any transport/500 error as a negative pass.
    const values: string[] = [];
    const visit = (v: any, depth = 0) => {
      if (depth > 6 || !v) return;
      if (typeof v === "string") values.push(v);
      else if (typeof v === "object") {
        if (v.message) values.push(v.message);
        Object.values(v).forEach((c) => visit(c, depth + 1));
      }
    };
    visit(error);
    if (!values.includes(expectedCode))
      throw new Error(
        `Expected error ${expectedCode}; observed ${format(error)}`,
      );
    return expectedCode;
  }
  throw new Error(`Expected rejection ${expectedCode}; request succeeded`);
}
