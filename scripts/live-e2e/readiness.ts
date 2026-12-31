import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import type { readDemoListReadiness } from "../../site/api/readiness";

const apiOrigin = "https://api.voltra.app";
const appOrigin = "https://docs.voltra.app";

async function json(url: string, payload?: unknown[]): Promise<unknown> {
  const response = await fetch(url, {
    ...(payload === undefined
      ? {}
      : {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
        }),
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  assert.ok(
    response.ok,
    `${new URL(url).pathname} returned ${response.status}`,
  );
  return response.json();
}

type ReadinessReport = {
  revision: string;
  samples: Awaited<ReturnType<typeof readDemoListReadiness>>;
};
type RPCPage = { items: Record<string, unknown>[]; cursor?: string };

/** Verify the fixed deployment and both the canonical sample and public list pages. */
export async function verifyListReadiness(
  report: ReadinessReport,
  revision: string,
  request: typeof json = json,
) {
  assert.equal(report.revision, revision, "Direct Lambda revision");
  assert.equal(
    ((await request(`${apiOrigin}/revision`, [])) as { revision?: string })
      .revision,
    revision,
    "Public API revision",
  );
  assert.deepEqual(report.samples.map(({ type }) => type).sort(), [
    "Car",
    "Person",
  ]);
  for (const {
    type,
    primary,
    sampled,
    memberships,
    moreCanonical,
  } of report.samples) {
    assert.ok(Number.isInteger(sampled) && sampled >= 0 && sampled <= 8);
    assert.equal(
      memberships,
      sampled,
      `${type}: missing identity membership in bounded canonical sample`,
    );
    const pageSize = 2;
    const list = async (cursor?: string) =>
      (await request(`${apiOrigin}/db/list`, [
        type,
        { itemsPerPage: pageSize, cursor },
        [primary],
      ])) as RPCPage;
    const first = await list();
    assert.ok(
      first.items.length >= Math.min(sampled, pageSize),
      `${type}: first RPC page is incomplete`,
    );
    assert.ok(first.items.length <= pageSize);
    assert.ok(
      first.items.every(
        (item) =>
          typeof item[primary] === "string" ||
          typeof item[primary] === "number",
      ),
    );
    if (!sampled && !moreCanonical)
      assert.equal(
        first.items.length,
        0,
        `${type}: unexpected rows for empty canonical sample`,
      );
    if (sampled > pageSize)
      assert.ok(first.cursor, `${type}: missing RPC continuation`);
    if (first.cursor) {
      const second = await list(first.cursor);
      assert.ok(
        second.items.length > 0 && second.items.length <= pageSize,
        `${type}: invalid second RPC page`,
      );
      assert.ok(
        second.items.length >=
          Math.min(Math.max(0, sampled - pageSize), pageSize),
      );
      const ids = [...first.items, ...second.items].map(
        (item) => item[primary],
      );
      assert.ok(
        ids.every((id) => typeof id === "string" || typeof id === "number"),
      );
      assert.equal(
        new Set(ids).size,
        ids.length,
        `${type}: duplicate RPC pagination identity`,
      );
      assert.notEqual(
        second.cursor,
        first.cursor,
        `${type}: RPC cursor did not advance`,
      );
    }
    console.log(
      `${type}: ${sampled} sampled canonical rows, ${memberships} identity memberships; RPC pagination checked${moreCanonical ? " (additional canonical rows may exist)" : ""}`,
    );
  }
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const [, , responseFile, revision] = process.argv;
  assert.match(revision ?? "", /^[a-f0-9]{40}$/);
  const response = JSON.parse(await readFile(responseFile, "utf8"));
  assert.equal(response.statusCode, 200);
  for (let attempt = 0; ; attempt++) {
    const current = await json(
      `${appOrigin}/revision.json?expected=${revision}`,
    ).catch(() => ({}));
    if ((current as { revision?: string })?.revision === revision) break;
    assert.ok(attempt < 11, "Public app revision did not activate");
    await new Promise((resolve) => setTimeout(resolve, 5_000));
  }
  await verifyListReadiness(JSON.parse(response.body), revision);
}
