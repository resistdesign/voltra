import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  DEMO_HEALTH_EVENT_MAX_AGE_SECONDS,
  DEMO_HEALTH_TIMEOUT_SECONDS,
} from "../common/Constants";
import { awsJson, demoStackName, resolveDemoFunctions } from "./awsCli";

/** Resolve the deployed revision and require an owner-managed worker quiet window. */
export const prepareCloudConfirmation = async (revision: string) => {
  assert.match(revision, /^[a-f0-9]{40}$/, "A full deployed SHA is required");
  assert.equal(
    execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
    revision,
    "Runner checkout differs from the expected deployment",
  );
  const declaredAt = process.env.VOLTRA_HEALTH_PAUSED_AT ?? "";
  assert.match(
    declaredAt,
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/,
    "Set VOLTRA_HEALTH_PAUSED_AT to the UTC time both owner pauses were confirmed",
  );
  const pausedAt = Date.parse(declaredAt);
  // Allow already accepted events to expire at both services and in-flight work to finish.
  const drainSeconds =
    2 * DEMO_HEALTH_EVENT_MAX_AGE_SECONDS + DEMO_HEALTH_TIMEOUT_SECONDS;
  assert.ok(
    Number.isFinite(pausedAt) && Date.now() - pausedAt >= drainSeconds * 1_000,
    `The owner-managed Health quiet window must drain for ${drainSeconds} seconds`,
  );

  const { api, worker } = await resolveDemoFunctions();
  if (process.env.VOLTRA_API_FUNCTION)
    assert.equal(process.env.VOLTRA_API_FUNCTION, api);
  const resource = await awsJson<{
    StackResourceDetail: { PhysicalResourceId: string };
  }>([
    "cloudformation",
    "describe-stack-resource",
    "--stack-name",
    demoStackName(),
    "--logical-resource-id",
    "DemoHealthSchedule",
  ]);
  const configuration = await awsJson<{ Timeout: number }>([
    "lambda",
    "get-function-configuration",
    "--function-name",
    worker,
  ]);
  assert.equal(
    configuration.Timeout,
    DEMO_HEALTH_TIMEOUT_SECONDS,
    "Unexpected worker drain timeout",
  );
  const ruleName = resource.StackResourceDetail.PhysicalResourceId;
  assert.ok(ruleName, "Demo Health schedule must exist");

  const verifyQuiet = async (): Promise<void> => {
    const [rule, concurrency] = await Promise.all([
      awsJson<{ State: string }>([
        "events",
        "describe-rule",
        "--name",
        ruleName,
      ]),
      awsJson<{ ReservedConcurrentExecutions?: number }>([
        "lambda",
        "get-function-concurrency",
        "--function-name",
        worker,
      ]),
    ]);
    assert.equal(
      rule.State,
      "DISABLED",
      "The owner must disable the Health schedule",
    );
    assert.equal(
      concurrency.ReservedConcurrentExecutions,
      0,
      "The owner must set worker reserved concurrency to zero",
    );
  };
  await verifyQuiet();
  console.info(
    "Health quiet window verified. The owner must resume the worker after confirmation and any recovery.",
  );
  return { api, verifyQuiet };
};
