import assert from "node:assert/strict";
import {
  verifyAppRevision,
  verifyListReadiness,
  type ReadinessReport,
} from "../../scripts/live-e2e/readiness";

const verifyReadiness = async (): Promise<void> => {
  const revision = process.env.GITHUB_SHA ?? "";
  assert.match(revision, /^[a-f0-9]{40}$/);
  const input = process.env.DEMO_READINESS_REPORT;
  assert.ok(input, "The deployment must supply a read-only canonical sample");
  const report = JSON.parse(input) as ReadinessReport;
  assert.equal(report.revision, revision, "Direct Lambda revision");
  await verifyAppRevision(revision);
  await verifyListReadiness(report, revision);
};

await verifyReadiness();
