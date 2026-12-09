import type { BaseItemRelationshipInfo } from "../../src/common/ItemRelationshipInfoTypes";

export const LIVE_LIMITS = Object.freeze({
  fixtures: 560,
  edges: 96,
  requests: 1400,
  nativeRequests: 60000,
  cleanupNativeRequests: 30000,
  cleanupRequests: 350,
  pages: 96,
  requestMs: 20000,
  runtimeMs: 45 * 60 * 1000,
  cleanupMs: 20 * 60 * 1000,
  readinessAttempts: 12,
  concurrency: 1,
  seedBatch: 20,
  edgeBatch: 8,
  cleanupBatch: 12,
  batchMs: 18000,
});
export type Fixture = { type: string; item: Record<string, any> };
/** Reconstructible exact manifest, never a prefix deletion or an authorization token. */
export function fixtureManifest(run: string) {
  if (!/^e2e-[a-f0-9]{24}$/.test(run)) throw new Error("INVALID_TEST_RUN");
  const id = (name: string) => `${run}/${name}`;
  const rows: Fixture[] = [];
  const add = (
    type: string,
    key: string | number,
    values: Record<string, any>,
  ) => rows.push({ type, item: { id: key, run, ...values } });
  add("CommunityMember", id("a"), {
    displayName: "Alex River",
    active: true,
    immutableLabel: "original",
    privateNote: "synthetic-only",
  });
  add("CommunityMember", id("a!"), { displayName: "Bea Hill", active: false });
  add("CommunityMember", id("é/#%"), {
    displayName: "Chloé Lake",
    active: true,
  });
  add("Community", id("a"), { name: "Garden" });
  add("Community", id("b"), { name: "Science" });
  const posts = [
    ["p0", "River garden notes", 1, true, "green", ["garden", "shared"], ""],
    [
      "p1",
      "River science notes",
      1,
      true,
      "blue",
      ["science", "shared"],
      undefined,
    ],
    ["p2", "Quiet garden", 2, false, "green", [], "quiet"],
    ["p3", "RIVER garden notes", 2, true, "red", ["garden"], undefined],
    ["p4", "Unicode café", 3, false, "", ["café"], undefined],
    ["p5", "Plain log", 3, true, undefined, [], undefined],
  ] as const;
  for (const [
    key,
    title,
    publishedAt,
    active,
    catalogCode,
    tags,
    subtitle,
  ] of posts)
    add("CommunityPost", id(key), {
      title,
      publishedAt,
      active,
      tags: [...tags],
      format: "note",
      suggestedLabel: "ordinary",
      ...(catalogCode === undefined ? {} : { catalogCode }),
      ...(subtitle === undefined ? {} : { subtitle }),
    });
  add("CommunityComment", id("c0"), {
    body: "Useful garden reply",
    publishedAt: 1,
  });
  add("CommunityComment", id("c1"), { body: "Science reply", publishedAt: 2 });
  add("CommunityCatalog", id("green"), {
    code: "green",
    active: true,
    ordinal: 0,
  });
  add("CommunityCatalog", id("green-copy"), {
    code: "green",
    active: true,
    ordinal: 1,
  });
  add("CommunityCatalog", id("blue"), {
    code: "blue",
    active: false,
    ordinal: 2,
  });
  add("CommunityCatalog", id("empty"), { code: "", active: true, ordinal: 3 });
  // Beyond default maxSortCandidates=512 and sourcePageSize=32; reuse in selectivity/broad tests.
  for (let n = 0; n < 520; n++)
    add("CommunityPost", id(`000-${String(n).padStart(3, "0")}`), {
      title: "Unrelated log",
      publishedAt: 0,
      active: false,
      catalogCode: "unrelated",
    });
  add("CommunityReceipt", 0, { value: 0 });
  add("CommunityReceipt", Number.parseInt(run.slice(4, 15), 16), { value: 1 });
  rows.push({
    type: "Car",
    item: {
      id: id("mcp-car"),
      make: `${run}Make`,
      model: "Synthetic Garden",
      year: 2022,
    },
  });
  rows.push({
    type: "Person",
    item: {
      id: id("mcp-person"),
      firstName: "Synthetic",
      lastName: "Example",
      age: 18,
      phoneNumber: "+1 (555) 000-0000",
      email: `${run}@example.invalid`,
      likesCheese: false,
      dietaryRestrictions: "None",
    },
  });
  add("CommunityMember", "0", { displayName: "Zero", active: false });
  const edges: BaseItemRelationshipInfo[] = [];
  const edge = (
    fromTypeName: string,
    fromTypeFieldName: string,
    from: string | number,
    to: string | number,
  ) =>
    edges.push({
      fromTypeName,
      fromTypeFieldName,
      fromTypePrimaryFieldValue: typeof from === "string" ? id(from) : from,
      toTypePrimaryFieldValue: typeof to === "string" ? id(to) : to,
    });
  for (const p of ["p0", "p1", "p2"]) edge("Community", "posts", "a", p);
  for (const p of ["p1", "p3"]) edge("Community", "posts", "b", p);
  edge("Community", "members", "a", "a");
  edge("Community", "members", "a", "a!");
  edge("Community", "members", "b", "é/#%");
  for (const p of ["p0", "p2"]) edge("CommunityPost", "author", p, "a");
  for (const p of ["p1", "p3"]) edge("CommunityPost", "author", p, "a!");
  edge("CommunityPost", "editor", "p0", "a!");
  edge("CommunityPost", "comments", "p0", "c0");
  edge("CommunityPost", "comments", "p1", "c1");
  edge("CommunityComment", "author", "c0", "é/#%");
  edge("CommunityComment", "author", "c1", "a");
  edge("CommunityComment", "post", "c0", "p0");
  edge("CommunityComment", "post", "c1", "p1");
  edge("CommunityMember", "manager", "a", "a!");
  edge("CommunityMember", "mentor", "a", "é/#%");
  edge("CommunityMember", "friends", "a", "a");
  edge("CommunityMember", "friends", "a", "a!");
  edge("CommunityReceipt", "post", 0, "p0");
  edge("Person", "car", "mcp-person", "mcp-car");
  edges.push({
    fromTypeName: "CommunityMember",
    fromTypeFieldName: "friends",
    fromTypePrimaryFieldValue: "0",
    toTypePrimaryFieldValue: "0",
  });
  for (let n = 0; n < 40; n++)
    edge("CommunityPost", "editor", `000-${String(n).padStart(3, "0")}`, "a!");
  if (rows.length > LIVE_LIMITS.fixtures || edges.length > LIVE_LIMITS.edges)
    throw new Error("FIXTURE_BUDGET");
  const mutationEdges: BaseItemRelationshipInfo[] = [
    ...edges,
    {
      fromTypeName: "CommunityPost",
      fromTypeFieldName: "author",
      fromTypePrimaryFieldValue: id("p0"),
      toTypePrimaryFieldValue: id("a!"),
    },
    {
      fromTypeName: "CommunityMember",
      fromTypeFieldName: "sealedFriends",
      fromTypePrimaryFieldValue: id("a"),
      toTypePrimaryFieldValue: id("a!"),
    },
  ];
  return {
    run,
    id,
    rows,
    edges,
    mutationEdges,
    alternateMappings: rows.filter(
      (r) =>
        r.type === "CommunityCatalog" ||
        (r.type === "CommunityPost" &&
          ["p0", "p2", "p4"].map(id).includes(r.item.id)),
    ),
    // Additional possible writes begin absent; reservations never seed them.
    mutations: [
      ...rows,
      { type: "CommunityPost", item: { id: id("invalid"), run } },
      {
        type: "CommunityRestricted",
        item: { id: id("deny"), value: `${run}/restricted` },
      },
    ],
    files: [`${run}/files/confirmation.txt`],
    healthManifest: `${run}/health-manifest`,
    posts: ["p0", "p1", "p2", "p3", "p4", "p5"].map(id),
  };
}

/** Ownership evidence is an exact stored value, including schema-valid legacy demo fixtures. */
export function ownershipEvidence(row: Fixture) {
  const field =
    row.type === "Car"
      ? "make"
      : row.type === "Person"
        ? "email"
        : row.type === "CommunityRestricted"
          ? "value"
          : "run";
  return { field, value: row.item[field] };
}

/** Every deliberately written field variant, including states whose canonical row may be lost. */
export function mutationSnapshots(
  row: Fixture,
  run: string,
): Record<string, any>[] {
  const id = (name: string) => `${run}/${name}`;
  const variants = [row.item];
  if (row.type === "CommunityPost") {
    if (row.item.id === id("invalid"))
      variants.push({
        ...row.item,
        title: "invalid",
        active: true,
        publishedAt: 1,
        score: -1,
      });
    if (row.item.id === id("p0"))
      variants.push({
        ...row.item,
        title: "Reused post",
        publishedAt: 1,
        active: true,
        tags: [],
      });
    if (row.item.id === id("p3"))
      variants.push({ ...row.item, title: "Phantom witness" });
    if (row.item.id === id("p5"))
      for (const score of [1, 2, 3])
        variants.push({ ...row.item, title: "Updated log", score });
  }
  return variants;
}
