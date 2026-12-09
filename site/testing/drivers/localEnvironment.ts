import { fixtureManifest } from "../fixtures";
import { equal } from "../report";
import { DemoCollectionTypeInfoMap } from "../../common/DemoCollections";
import { installLocalSdkDouble } from "./localSdkDouble";

/** Offline native/HTTP environment. Every external service transport is intercepted. */
export async function localEnvironment(run: string) {
  // Explicit fake credentials, blocked SDK/HTTP transports: no ambient credential lookup or AWS access.
  process.env.AWS_ACCESS_KEY_ID = "offline-only";
  process.env.AWS_SECRET_ACCESS_KEY = "offline-only";
  process.env.AWS_REGION = "us-east-1";
  const { S3 } = await import("@aws-sdk/client-s3");
  const realFetch = globalThis.fetch,
    realSend = S3.prototype.send;
  const files = new Map<string, string>();
  globalThis.fetch = (async (input: any, init?: RequestInit) => {
    const url = new URL(String(input));
    if (!url.hostname.endsWith("amazonaws.com"))
      throw new Error("LOCAL_HTTP_FORBIDDEN");
    const key = decodeURIComponent(url.pathname.replace(/^\//, ""));
    equal(key, `${run}/files/confirmation.txt`);
    if (init?.method === "PUT") {
      equal((init.headers as any)["If-None-Match"], "*");
      if (files.has(key)) return new Response("exists", { status: 412 });
      files.set(key, String(init.body));
      return new Response("", { status: 200 });
    }
    return files.has(key)
      ? new Response(files.get(key), { status: 200 })
      : new Response("missing", { status: 404 });
  }) as typeof fetch;
  S3.prototype.send = (async (command: any) => {
    equal(command.constructor.name, "DeleteObjectCommand");
    equal(command.input.Key, `${run}/files/confirmation.txt`);
    files.delete(command.input.Key);
    return {};
  }) as any;
  process.env.INDEXING_TABLE = "LocalUnifiedIndex";
  process.env.HEALTH_TABLE = "LocalHealth";
  process.env.S3_API_BUCKET_NAME = "local-never-contacted";
  for (const type of Object.keys(DemoCollectionTypeInfoMap))
    process.env[`TABLE_${type.toUpperCase()}`] = `Local-${type}`;
  const { ddbClient } = await import("../../api/ddbClient");
  const { DynamoDBClient } = await import("@aws-sdk/client-dynamodb");
  const originalDynamoSend = DynamoDBClient.prototype.send;
  const offline = installLocalSdkDouble(ddbClient);
  const sharedSend = ddbClient.send.bind(ddbClient);
  ddbClient.send = sharedSend;
  DynamoDBClient.prototype.send = function (command: any, ...args: any[]) {
    return (sharedSend as any)(command, ...args);
  } as any;

  return {
    offline,
    ddbClient,
    files,
    fileFetch: globalThis.fetch,
    restore: () => {
      globalThis.fetch = realFetch;
      S3.prototype.send = realSend;
      offline.remove();
      DynamoDBClient.prototype.send = originalDynamoSend;
      delete (ddbClient as any).send;
    },
  };
}
