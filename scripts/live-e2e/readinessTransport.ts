import assert from "node:assert/strict";
import { verifyListReadiness, type ReadinessReport } from "./readiness";

/** Cheap negative checks through the same bounded transport as deployment readiness. */
export const verifyReadinessRejections = async (): Promise<void> => {
  const revision = "local";
  const cases = [
    { known: 2, pages: [["a", "a"]], error: /duplicate RPC identity/ },
    { known: 3, pages: [["a", "b"], ["b"]], error: /duplicate RPC identity/ },
    { known: 2, pages: [["a"]], error: /first RPC page is incomplete/ },
    { known: 3, pages: [["a", "b"], []], error: /invalid second RPC page/ },
    { known: 1, pages: [["a", "b"]], error: /unexpected RPC cardinality/ },
    {
      known: 3,
      pages: [
        ["a", "b"],
        ["c", "d"],
      ],
      error: /unexpected RPC cardinality/,
    },
  ];
  for (const { known, pages, error } of cases) {
    const report: ReadinessReport = {
      revision,
      samples: [
        {
          type: "Car",
          primary: "id",
          sampled: known,
          memberships: known,
          moreCanonical: false,
        },
        {
          type: "Person",
          primary: "id",
          sampled: 0,
          memberships: 0,
          moreCanonical: false,
        },
      ],
    };
    let listRequests = 0;
    await assert.rejects(
      verifyListReadiness(report, revision, async (url) => {
        if (url.endsWith("/revision")) return { revision };
        const ids = pages[listRequests++];
        assert.ok(
          ids && listRequests <= 2,
          "readiness exceeded the page budget",
        );
        return {
          items: ids.map((id) => ({ id })),
          cursor: listRequests < pages.length ? "next" : undefined,
        };
      }),
      error,
    );
  }
};
