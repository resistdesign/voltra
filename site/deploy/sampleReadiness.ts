import assert from "node:assert/strict";
import { appendFile } from "node:fs/promises";
import type { ReadinessReport } from "../../scripts/live-e2e/readiness";
import { DEMO_READINESS_EVENT } from "../common/Constants";
import { invokeDemoApi } from "./awsCli";

const sampleReadiness = async (): Promise<void> => {
  const { GITHUB_OUTPUT, GITHUB_SHA, VOLTRA_API_FUNCTION } = process.env;
  assert.ok(GITHUB_OUTPUT && GITHUB_SHA && VOLTRA_API_FUNCTION);
  const report = await invokeDemoApi<ReadinessReport>(
    VOLTRA_API_FUNCTION,
    DEMO_READINESS_EVENT,
  );
  assert.equal(report.revision, GITHUB_SHA, "Direct Lambda revision");
  assert.equal(report.samples.length, 2);
  const samples = report.samples.map(
    ({ type, primary, sampled, memberships, moreCanonical }) => ({
      type,
      primary,
      sampled,
      memberships,
      moreCanonical,
    }),
  );
  await appendFile(
    GITHUB_OUTPUT,
    `readiness=${JSON.stringify({ revision: report.revision, samples })}\n`,
  );
};

await sampleReadiness();
