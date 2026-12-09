import fs from "node:fs/promises";
const revision =
  process.env.GITHUB_SHA ?? process.env.VOLTRA_REVISION ?? "local";
await fs.writeFile("public/revision.json", JSON.stringify({ revision }) + "\n");
