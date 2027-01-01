import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { DEMO_LAMBDA_RUNTIME } from "../common/Constants";
import { DEMO_API_ARCHIVE } from "./artifacts";

const packageApi = async (): Promise<void> => {
  assert.equal(
    `nodejs${process.versions.node.split(".")[0]}.x`,
    DEMO_LAMBDA_RUNTIME,
  );
  const revision =
    process.env.GITHUB_SHA ?? process.env.VOLTRA_REVISION ?? "local";
  const app = JSON.parse(await readFile("site-dist/app/revision.json", "utf8"));
  assert.equal(app.revision, revision, "Built app revision");
  await readFile("site-dist/app/index.html");

  // Load the real bundle with inert table names. These two handler calls perform no AWS IO.
  process.env.INDEXING_TABLE = "offline-index";
  process.env.HEALTH_TABLE = "offline-health";
  const { handler, healthHandler } = await import(
    pathToFileURL(resolve("site-dist/api/index.js")).href
  );
  const response = await handler({
    path: "/revision",
    httpMethod: "POST",
    body: "[]",
  });
  assert.equal(response.statusCode, 200);
  assert.equal(
    JSON.parse(response.body).revision,
    revision,
    "Built API revision",
  );
  await assert.rejects(
    healthHandler({ httpMethod: "POST", body: "{}" }),
    /Expected the scheduled Voltra Health event/,
  );
  await rm(DEMO_API_ARCHIVE, { force: true });
  execFileSync("zip", ["-q", "-r", resolve(DEMO_API_ARCHIVE), "."], {
    cwd: "site-dist/api",
  });
  execFileSync("unzip", ["-tq", DEMO_API_ARCHIVE]);
  console.log(
    `Verified and packaged demo revision ${revision} on Node ${process.versions.node}`,
  );
};

await packageApi();
