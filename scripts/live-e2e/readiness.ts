import assert from "node:assert/strict";
import type { readDemoListReadiness } from "../../site/api/readiness";

import { DEMO_ORM_ROUTE_PATH, DOMAINS } from "../../site/common/Constants";

const apiOrigin = `https://${DOMAINS.API}`;
const appOrigin = `https://${DOMAINS.APP}`;

const json = async (url: string, payload?: unknown[]): Promise<unknown> => {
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
};

export type ReadinessReport = {
  revision: string;
  samples: Awaited<ReturnType<typeof readDemoListReadiness>>;
};
type RPCPage = { items: Record<string, unknown>[]; cursor?: string };

/** Verify the fixed deployment and both the canonical sample and public list pages. */
export const verifyListReadiness = async (
  report: ReadinessReport,
  revision: string,
  request: typeof json = json,
): Promise<void> => {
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
      (await request(`${apiOrigin}${DEMO_ORM_ROUTE_PATH}/list`, [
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
    if (sampled > pageSize)
      assert.ok(first.cursor, `${type}: missing RPC continuation`);
    const second = first.cursor ? await list(first.cursor) : undefined;
    if (second) {
      assert.ok(
        second.items.length > 0 && second.items.length <= pageSize,
        `${type}: invalid second RPC page`,
      );
      assert.ok(
        second.items.length >=
          Math.min(Math.max(0, sampled - pageSize), pageSize),
        `${type}: second RPC page is incomplete`,
      );
      assert.notEqual(
        second.cursor,
        first.cursor,
        `${type}: RPC cursor did not advance`,
      );
    }
    const ids = [...first.items, ...(second?.items ?? [])].map(
      (item) => item[primary],
    );
    assert.ok(
      ids.every((id) => typeof id === "string" || typeof id === "number"),
      `${type}: invalid RPC identity`,
    );
    assert.equal(
      new Set(ids).size,
      ids.length,
      `${type}: duplicate RPC identity`,
    );
    if (!moreCanonical && sampled <= 2 * pageSize) {
      assert.equal(
        ids.length,
        sampled,
        `${type}: unexpected RPC cardinality for complete canonical sample`,
      );
      assert.ok(
        !(second ? second.cursor : first.cursor),
        `${type}: unexpected RPC continuation for complete canonical sample`,
      );
    }
    console.log(
      `${type}: ${sampled} sampled canonical rows, ${memberships} identity memberships; RPC pagination checked${moreCanonical ? " (additional canonical rows may exist)" : ""}`,
    );
  }
};

/** Bound the wait for GitHub Pages to serve the published revision. */
export const verifyAppRevision = async (revision: string): Promise<void> => {
  for (let attempt = 0; ; attempt++) {
    const current = await json(
      `${appOrigin}/revision.json?expected=${revision}`,
    ).catch(() => ({}));
    if ((current as { revision?: string })?.revision === revision) break;
    assert.ok(attempt < 11, "Public app revision did not activate");
    await new Promise((resolve) => setTimeout(resolve, 5_000));
  }
};
