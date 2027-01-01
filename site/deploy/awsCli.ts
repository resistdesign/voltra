import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const execute = promisify(execFile);

/** Use the deployment workflow's ambient AWS credentials. */
export const aws = async (
  args: string[],
  options: { timeout?: number; attempts?: string } = {},
): Promise<string> => {
  const { stdout } = await execute("aws", [...args, "--output", "json"], {
    maxBuffer: 1024 * 1024,
    timeout: options.timeout ?? 60_000,
    env: {
      ...process.env,
      AWS_PAGER: "",
      AWS_MAX_ATTEMPTS: options.attempts ?? process.env.AWS_MAX_ATTEMPTS,
    },
  });
  return stdout;
};

export const awsJson = async <T>(args: string[]): Promise<T> =>
  JSON.parse(await aws(args)) as T;

export const demoStackName = (): string => {
  const name = process.env.AWS_STACK_NAME;
  assert.ok(name, "AWS_STACK_NAME is required");
  return name;
};

/** Read both function names in one stack lookup. */
export const resolveDemoFunctions = async () => {
  const stack = await awsJson<{
    Stacks: [{ Outputs?: { OutputKey: string; OutputValue: string }[] }];
  }>(["cloudformation", "describe-stacks", "--stack-name", demoStackName()]);
  const outputs = stack.Stacks[0]?.Outputs;
  const api = outputs?.find(
    ({ OutputKey }) => OutputKey === "APIFunctionName",
  )?.OutputValue;
  const worker = outputs?.find(
    ({ OutputKey }) => OutputKey === "DemoHealthFunctionName",
  )?.OutputValue;
  assert.ok(
    api && worker,
    "Demo API and Health worker stack outputs are required",
  );
  return { api, worker };
};

/** Invoke once through IAM and accept only a successful Lambda and application response. */
export const invokeDemoApi = async <T>(
  functionName: string,
  event: object,
): Promise<T> => {
  const dir = await mkdtemp(join(tmpdir(), "voltra-lambda-"));
  try {
    const payload = join(dir, "payload.json");
    const responseFile = join(dir, "response.json");
    await writeFile(payload, JSON.stringify(event));

    const metadata = JSON.parse(
      await aws(
        [
          "lambda",
          "invoke",
          "--function-name",
          functionName,
          "--cli-binary-format",
          "raw-in-base64-out",
          "--payload",
          `fileb://${payload}`,
          "--cli-connect-timeout",
          "5",
          "--cli-read-timeout",
          "35",
          responseFile,
        ],
        { timeout: 40_000, attempts: "1" },
      ),
    );
    const response = JSON.parse(await readFile(responseFile, "utf8"));
    if (
      metadata.StatusCode !== 200 ||
      metadata.FunctionError ||
      response.statusCode !== 200
    ) {
      throw new Error(
        `Direct Lambda invocation failed: ${response.errorType ?? "unexpected response"}`,
      );
    }
    return JSON.parse(response.body) as T;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};
