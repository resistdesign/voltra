import assert from "node:assert/strict";
import { appendFile } from "node:fs/promises";
import { DEMO_LAMBDA_RUNTIME } from "../common/Constants";
import { aws, awsJson, resolveDemoFunctions } from "./awsCli";
import { DEMO_API_ARCHIVE, demoArchiveDigest } from "./artifacts";

const activateApi = async (): Promise<void> => {
  const digest = await demoArchiveDigest();
  const { api, worker } = await resolveDemoFunctions();
  for (const name of [api, worker]) {
    await aws([
      "lambda",
      "update-function-code",
      "--function-name",
      name,
      "--zip-file",
      `fileb://${DEMO_API_ARCHIVE}`,
    ]);
    await aws(["lambda", "wait", "function-updated", "--function-name", name], {
      timeout: 310_000,
    });

    const config = await awsJson<{
      CodeSha256: string;
      Handler: string;
      Runtime: string;
      State: string;
      LastUpdateStatus: string;
    }>(["lambda", "get-function-configuration", "--function-name", name]);
    assert.equal(config.CodeSha256, digest, "Activated Lambda archive digest");
    assert.equal(config.State, "Active");
    assert.equal(config.LastUpdateStatus, "Successful");
    assert.equal(
      config.Handler,
      name === worker ? "index.healthHandler" : "index.handler",
    );
    assert.equal(config.Runtime, DEMO_LAMBDA_RUNTIME, "Activated Lambda runtime");
    console.log(
      `Verified activated ${name === worker ? "Health worker" : "API"} artifact from Lambda configuration`,
    );
  }
  if (process.env.GITHUB_OUTPUT) {
    assert.match(api, /^[a-zA-Z0-9_-]+$/);
    await appendFile(process.env.GITHUB_OUTPUT, `api_function=${api}\n`);
  }
};

await activateApi();
