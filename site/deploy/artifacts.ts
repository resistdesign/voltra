import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

export const DEMO_API_ARCHIVE = "site-dist/demo-api.zip";

/** Lambda reports the base64 SHA-256 of the uploaded archive. */
export const demoArchiveDigest = async (): Promise<string> =>
  createHash("sha256")
    .update(await readFile(DEMO_API_ARCHIVE))
    .digest("base64");
