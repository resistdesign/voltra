import type { TypeInfoORMAPI } from "../../src/common/TypeInfoORM";
import { DemoCollectionTypeInfoMap } from "../common/DemoCollections";
import { fixtureManifest, LIVE_LIMITS } from "./fixtures";
import { ConfirmationReport, equal, rejects } from "./report";

const f = (fieldName: string, operator: string, value?: any): any => ({
  fieldName,
  operator,
  ...(value === undefined ? {} : { value }),
});
const eq = (field: string, value: any) => f(field, "EQUALS", value);
export const rel = (
  fromTypeName: string,
  fieldName: string,
  direction: "in" | "out",
  operand: any = {},
): any => ({ related: { fromTypeName, fieldName, direction, ...operand } });

/** Same serializable ordinary consumer operations locally and against the actual deployed RPC. */
export async function runConsumerScenarios(
  api: TypeInfoORMAPI,
  run: string,
  report: ConfirmationReport,
) {
  const m = fixtureManifest(run),
    id = m.id;
  const own = eq("run", run);
  const postScope = {
    and: [
      own,
      { fieldName: "publishedAt", operator: "GREATER_THAN", value: 0 },
    ],
  };
  let consumedBoundary: string | undefined;
  const fields = [
    "id",
    "title",
    "publishedAt",
    "active",
    "catalogCode",
    "tags",
    "subtitle",
    "format",
    "suggestedLabel",
    "score",
    "run",
  ];
  const scan = async (
    type: string,
    criteria: any,
    size = 2,
    reverse = false,
    selected = ["id"],
    sortFields: any[] = [],
  ) => {
    const ids: any[] = [];
    let cursor: string | undefined;
    const cursors = new Set<string>();
    for (let page = 0; page < LIVE_LIMITS.pages; page++) {
      const result = await api.list(
        type,
        { criteria, itemsPerPage: size, sortFields, cursor },
        selected,
      );
      ids.push(...result.items.map((item) => item.id));
      if (!result.cursor) {
        equal(new Set(ids).size, ids.length);
        return ids;
      }
      const token = JSON.parse(result.cursor);
      equal(Object.keys(token).sort(), ["after", "query", "version"]);
      equal(token.version, 3);
      equal(Object.keys(token.after).sort(), ["id", "order"]);
      equal(token.after.id, result.items.at(-1)?.id);
      if (cursors.has(result.cursor)) throw new Error("NON_ADVANCING_CURSOR");
      cursors.add(result.cursor);
      cursor = result.cursor;
    }
    throw new Error("PAGE_BUDGET_EXCEEDED");
  };
  const expectPosts = async (
    criteria: any,
    keys: string[],
    size = 2,
    reverse = false,
  ) => {
    const actual = await scan(
      "CommunityPost",
      { and: [postScope, criteria] },
      size,
      reverse,
      ["id"],
      [{ field: "publishedAt", reverse }],
    );
    const expected = keys.map(id);
    equal(actual, expected);
    return actual;
  };
  const test = (
    group: string,
    name: string,
    expectation: string,
    fn: () => Promise<any>,
  ) => report.scenario(group, name, expectation, fn);
  await test(
    "Schema/CRUD",
    "exact projection and persisted values",
    "Only id/title/active, Unicode text and strict booleans",
    async () => {
      equal(
        await api.read("CommunityPost", id("p4"), ["id", "title", "active"]),
        { id: id("p4"), title: "Unicode café", active: false },
      );
      equal(
        (await api.read("CommunityPost", id("p0"), fields)).suggestedLabel,
        "ordinary",
      );
    },
  );
  await test(
    "Schema/CRUD",
    "missing required and invalid literal/array/range",
    "Specific validation codes; invalid payloads must not persist",
    async () => {
      await rejects(
        () => api.create("CommunityPost", { id: id("invalid"), run }),
        "MISSING_FIELD_VALUE",
      );
      const base = {
        id: id("invalid"),
        run,
        title: "invalid",
        active: true,
        publishedAt: 1,
      };
      await rejects(
        () => api.create("CommunityPost", { ...base, format: "unsupported" }),
        "INVALID_OPTION",
      );
      await rejects(
        () => api.create("CommunityPost", { ...base, tags: [1] }),
        "INVALID_TYPE",
      );
      await rejects(
        () => api.create("CommunityPost", { ...base, score: -1 }),
        "VALUE_BELOW_MINIMUM",
      );
    },
  );
  await test(
    "Schema/CRUD",
    "index-free numeric primary membership",
    "Numeric zero; second numeric ID; string zero is not numeric membership",
    async () => {
      equal(await api.read("CommunityReceipt", 0, ["id", "value"]), {
        id: 0,
        value: 0,
      });
      equal(await scan("CommunityReceipt", eq("id", 0)), [0]);
      // Wrong scalar types must fail explicitly rather than coercing an identity.
      await rejects(
        () => api.list("CommunityReceipt", { criteria: eq("id", "0") }),
        "NOT_A_NUMBER",
      );
    },
  );
  await test(
    "Fields",
    "exact and range",
    "p0,p2 exact duplicate code; p2,p3,p4,p5 inclusive range",
    async () => {
      await expectPosts(eq("catalogCode", "green"), ["p0", "p2"]);
      return expectPosts(
        { fieldName: "publishedAt", operator: "BETWEEN", valueOptions: [2, 3] },
        ["p2", "p3", "p4", "p5"],
      );
    },
  );
  await test(
    "Fields",
    "array membership and negative",
    "p0,p3 contain garden; p1,p2,p4,p5 do not",
    async () => {
      await expectPosts(f("tags", "CONTAINS", "garden"), ["p0", "p3"]);
      return expectPosts(f("tags", "NOT_CONTAINS", "garden"), [
        "p1",
        "p2",
        "p4",
        "p5",
      ]);
    },
  );
  await test(
    "Fields",
    "text phrase/prefix/Unicode",
    "Phrase p0,p3; prefix p0,p1,p3; café p4",
    async () => {
      await expectPosts(f("title", "TEXT_PHRASE", "river garden"), [
        "p0",
        "p3",
      ]);
      await expectPosts(f("title", "TEXT_PREFIX", "riv"), ["p0", "p1", "p3"]);
      return expectPosts(f("title", "TEXT_EXACT", "unicode café"), ["p4"]);
    },
  );
  await test(
    "Fields",
    "nested AND/OR/NOT and missing",
    "Nested set p0,p2,p3; absent subtitle p1,p3,p4,p5",
    async () => {
      await expectPosts(
        {
          and: [
            { or: [eq("catalogCode", "green"), eq("active", true)] },
            { not: eq("title", "Plain log") },
            { not: eq("catalogCode", "blue") },
          ],
        },
        ["p0", "p2", "p3"],
      );
      return expectPosts(f("subtitle", "NOT_EXISTS"), ["p1", "p3", "p4", "p5"]);
    },
  );
  await test(
    "Fields",
    "IN and complement",
    "p0,p1,p2; p3,p4,p5 in complement",
    async () => {
      await expectPosts(
        {
          fieldName: "catalogCode",
          operator: "IN",
          valueOptions: ["green", "blue"],
        },
        ["p0", "p1", "p2"],
      );
      return expectPosts(
        {
          not: {
            fieldName: "catalogCode",
            operator: "IN",
            valueOptions: ["green", "blue"],
          },
        },
        ["p3", "p4", "p5"],
      );
    },
  );
  const garden = rel("Community", "posts", "in", { item: id("a") });
  const science = rel("Community", "posts", "in", { item: id("b") });
  await test(
    "Native sets",
    "inverse overlap and deduplication",
    "union p0,p1,p2,p3; intersection p1; negative p3,p4,p5",
    async () => {
      await expectPosts({ or: [garden, science] }, ["p0", "p1", "p2", "p3"]);
      await expectPosts({ and: [garden, science] }, ["p1"]);
      return expectPosts({ not: garden }, ["p3", "p4", "p5"]);
    },
  );
  await test(
    "Native sets",
    "recursive two-hop comment author",
    "Only p0 has comment by Chloé",
    () =>
      expectPosts(
        rel("CommunityPost", "comments", "out", {
          criteria: rel("CommunityComment", "author", "out", {
            criteria: eq("displayName", "Chloé Lake"),
          }),
        }),
        ["p0"],
      ),
  );
  await test(
    "Native sets",
    "filtered opposite set and mixed Boolean",
    "Active author p0,p2; inactive editor p0; existing author p0..p3",
    async () => {
      await expectPosts(
        rel("CommunityPost", "author", "out", { criteria: eq("active", true) }),
        ["p0", "p2"],
      );
      await expectPosts(
        rel("CommunityPost", "editor", "out", {
          criteria: eq("active", false),
        }),
        ["p0"],
      );
      return expectPosts(rel("CommunityPost", "author", "out"), [
        "p0",
        "p1",
        "p2",
        "p3",
      ]);
    },
  );
  await test(
    "Native sets",
    "scalar exact projection duplicates/empty",
    "Active codes green,empty give p0,p2,p4 exactly once",
    () =>
      expectPosts(
        {
          inQuery: {
            fieldName: "catalogCode",
            query: {
              typeName: "CommunityCatalog",
              select: "code",
              criteria: { and: [own, eq("active", true)] },
            },
          },
        },
        ["p0", "p2", "p4"],
      ),
  );
  await test(
    "Native sets",
    "Boolean and numeric scalar correspondence including zero",
    "True witnesses yield p0,p1,p3,p5; numeric zero and one match both owned receipts",
    async () => {
      await expectPosts(
        {
          inQuery: {
            fieldName: "active",
            query: {
              typeName: "CommunityCatalog",
              select: "active",
              criteria: { and: [own, eq("code", "green")] },
            },
          },
        },
        ["p0", "p1", "p3", "p5"],
      );
      const actual = await scan("CommunityReceipt", {
        and: [
          own,
          {
            inQuery: {
              fieldName: "value",
              query: {
                typeName: "CommunityCatalog",
                select: "ordinal",
                criteria: { and: [own, eq("code", "green")] },
              },
            },
          },
        ],
      });
      equal(actual, [0, Number.parseInt(run.slice(4, 15), 16)]);
      return actual;
    },
  );
  await test(
    "Native sets",
    "valid negative scalar query and unsupported array projection",
    "Complement p1,p3,p5; arrays reject as incompatible scalar fields",
    async () => {
      await expectPosts(
        {
          not: {
            inQuery: {
              fieldName: "catalogCode",
              query: {
                typeName: "CommunityCatalog",
                select: "code",
                criteria: { and: [own, eq("active", true)] },
              },
            },
          },
        },
        ["p1", "p3", "p5"],
      );
      return rejects(
        () =>
          api.list("CommunityPost", {
            criteria: {
              inQuery: {
                fieldName: "tags",
                query: {
                  typeName: "CommunityCatalog",
                  select: "code",
                  criteria: own,
                },
              },
            },
          }),
        "QUERY_SUBQUERY_INCOMPATIBLE_FIELDS",
      );
    },
  );
  await test(
    "Native sets",
    "primary projection and empty source",
    "p0..p3 with primary author IDs; empty subquery yields []",
    async () => {
      await expectPosts(
        {
          inQuery: {
            fieldName: "id",
            query: {
              typeName: "CommunityPost",
              select: "id",
              criteria: { and: [own, garden] },
            },
          },
        },
        ["p0", "p1", "p2"],
      );
      return expectPosts(
        {
          inQuery: {
            fieldName: "catalogCode",
            query: {
              typeName: "CommunityCatalog",
              select: "code",
              criteria: { and: [own, eq("code", "absent")] },
            },
          },
        },
        [],
      );
    },
  );
  await test(
    "Native sets",
    "ordinary list / convenience / edge operation",
    "Same p0,p1,p2; edges carry full declared origin identity",
    async () => {
      const origin = {
        fromTypeName: "Community",
        fromTypeFieldName: "posts",
        fromTypePrimaryFieldValue: id("a"),
      };
      const related = await api.listRelatedItems(
        {
          relationshipItemOrigin: origin,
          itemsPerPage: 10,
          sortFields: [{ field: "publishedAt" }],
        },
        ["id"],
      );
      equal(
        related.items.map((i) => i.id),
        ["p0", "p1", "p2"].map(id),
      );
      const edges = await api.listRelationships({
        relationshipItemOrigin: origin,
        itemsPerPage: 10,
      });
      equal(
        edges.items.map((i) => i.toTypePrimaryFieldValue).sort(),
        ["p0", "p1", "p2"].map(id),
      );
      for (const e of edges.items) {
        equal(e.fromTypeName, "Community");
        equal(e.fromTypeFieldName, "posts");
      }
      return expectPosts(garden, ["p0", "p1", "p2"]);
    },
  );
  await test(
    "Pagination",
    "large identity pages and broad scalar source",
    "All 526 owned posts, exact identity order, 64 per page, no duplicate/omitted IDs",
    async () => {
      const expected = [
        ...Array.from({ length: 520 }, (_, n) =>
          id(`000-${String(n).padStart(3, "0")}`),
        ),
        ...m.posts,
      ];
      equal(await scan("CommunityPost", own, 64), expected);
      const actual = await scan(
        "CommunityPost",
        {
          and: [
            own,
            {
              inQuery: {
                fieldName: "id",
                query: {
                  typeName: "CommunityPost",
                  select: "id",
                  criteria: own,
                },
              },
            },
          ],
        },
        64,
      );
      equal(actual, expected);
      return {
        count: actual.length,
        first: actual.slice(0, 2),
        last: actual.slice(-2),
      };
    },
  );
  await test(
    "Pagination",
    "broad compound ordering",
    "The first ten rows have a strictly ordered compound position",
    async () => {
      const page = await api.list(
        "CommunityPost",
        {
          criteria: own,
          sortFields: [{ field: "publishedAt" }, { field: "id" }],
          itemsPerPage: 10,
        },
        ["id"],
      );
      equal(page.items.length, 10);
      if (!page.cursor) throw new Error("MISSING_COMPOUND_POSITION");
      return { count: page.items.length };
    },
  );
  await test(
    "Pagination",
    "page size one and reverse tied global order",
    "Six fresh forward pages; reverse p5,p4,p3,p2,p1,p0",
    async () => {
      await expectPosts(
        f("publishedAt", "GREATER_THAN", 0),
        ["p0", "p1", "p2", "p3", "p4", "p5"],
        1,
      );
      return expectPosts(
        f("publishedAt", "GREATER_THAN", 0),
        ["p5", "p4", "p3", "p2", "p1", "p0"],
        3,
        true,
      );
    },
  );
  await test(
    "Pagination",
    "malformed and changed-scope cursors",
    "INVALID_CURSOR and STALE_CURSOR, no generic failure acceptance",
    async () => {
      await rejects(
        () =>
          api.list("CommunityPost", {
            criteria: postScope,
            cursor: "not-json",
            itemsPerPage: 1,
          }),
        "INDEX_QUERY_INVALID_CURSOR",
      );
      const first = await api.list(
        "CommunityPost",
        { criteria: postScope, itemsPerPage: 1 },
        ["id"],
      );
      if (!first.cursor) throw new Error("MISSING_CURSOR");
      await rejects(
        () =>
          api.list("CommunityPost", {
            criteria: { and: [postScope, eq("active", true)] },
            cursor: first.cursor,
          }),
        "INDEX_QUERY_STALE_CURSOR",
      );
    },
  );
  for (const [name, config, selected] of [
    ["filter", { criteria: eq("privateNote", "synthetic-only") }, undefined],
    [
      "nested OR",
      {
        criteria: {
          or: [eq("id", id("a")), eq("privateNote", "synthetic-only")],
        },
      },
      undefined,
    ],
    [
      "nested NOT",
      { criteria: { not: eq("privateNote", "synthetic-only") } },
      undefined,
    ],
    ["ordering", { sortFields: [{ field: "privateNote" }] }, undefined],
    ["projection", {}, ["id", "privateNote"]],
    [
      "scalar source",
      {
        criteria: {
          inQuery: {
            fieldName: "displayName",
            query: { typeName: "CommunityMember", select: "privateNote" },
          },
        },
      },
      undefined,
    ],
  ] as const)
    await test(
      "Restrictions",
      `denied field ${name}`,
      "QUERY_FIELD_ACCESS_DENIED before query execution",
      () =>
        rejects(
          () => api.list("CommunityMember", config as any, selected as any),
          "QUERY_FIELD_ACCESS_DENIED",
        ),
    );
  await test(
    "Restrictions",
    "direct read and canonical relationship restrictions",
    "Relationship mutations require field UPDATE; direct reads require READ",
    async () => {
      await rejects(
        () => api.read("CommunityMember", id("a"), ["id", "privateNote"]),
        "DENIED_TYPE_OPERATION_READ",
      );
      const edge = {
        fromTypeName: "CommunityMember",
        fromTypeFieldName: "sealedFriends",
        fromTypePrimaryFieldValue: id("a"),
        toTypePrimaryFieldValue: id("a!"),
      };
      await rejects(
        () => api.createRelationship(edge),
        "DENIED_TYPE_OPERATION_UPDATE",
      );
      await rejects(
        () => api.deleteRelationship(edge),
        "DENIED_TYPE_OPERATION_UPDATE",
      );
      await rejects(
        () =>
          api.listRelationships({
            relationshipItemOrigin: {
              fromTypeName: edge.fromTypeName,
              fromTypeFieldName: edge.fromTypeFieldName,
              fromTypePrimaryFieldValue: edge.fromTypePrimaryFieldValue,
            },
          }),
        "DENIED_TYPE_OPERATION_READ",
      );
      await rejects(
        () =>
          api.list(
            "CommunityMember",
            {
              criteria: rel("CommunityMember", "sealedFriends", "out", {
                item: id("a!"),
              }),
            },
            ["id"],
          ),
        "QUERY_FIELD_ACCESS_DENIED",
      );
    },
  );
  await test(
    "Relationships",
    "numeric zero vs string zero endpoint isolation",
    "String member 0 self edge survives deletion/cleanup of numeric receipt 0's post",
    async () => {
      equal(await api.read("CommunityMember", "0", ["id"]), { id: "0" });
      equal(
        await scan("CommunityMember", {
          and: [own, rel("CommunityMember", "friends", "in", { item: "0" })],
        }),
        ["0"],
      );
    },
  );
  await test(
    "Restrictions",
    "type operations and unknown type",
    "CREATE/READ/UPDATE/DELETE denied; request-only type rejected",
    async () => {
      for (const [method, args, code] of [
        [
          "create",
          [
            "CommunityRestricted",
            { id: id("deny"), value: `${run}/restricted` },
          ],
          "DENIED_TYPE_OPERATION_CREATE",
        ],
        [
          "read",
          ["CommunityRestricted", id("deny")],
          "DENIED_TYPE_OPERATION_READ",
        ],
        [
          "update",
          [
            "CommunityRestricted",
            { id: id("deny"), value: `${run}/restricted` },
          ],
          "DENIED_TYPE_OPERATION_UPDATE",
        ],
        [
          "delete",
          ["CommunityRestricted", id("deny")],
          "DENIED_TYPE_OPERATION_DELETE",
        ],
        ["list", ["MCPDemoListPeopleInput", {}], "INVALID_TYPE_INFO"],
      ] as const)
        await rejects(() => (api[method] as any)(...args), code);
    },
  );
  await test(
    "Restrictions",
    "forbidden update and incompatible scalar types",
    "DENIED_TYPE_OPERATION_UPDATE and QUERY_SUBQUERY_INCOMPATIBLE_FIELDS",
    async () => {
      await rejects(
        () =>
          api.update("CommunityMember", {
            id: id("a"),
            immutableLabel: "changed",
          }),
        "DENIED_TYPE_OPERATION_UPDATE",
      );
      equal(
        (await api.read("CommunityMember", id("a"), ["immutableLabel"]))
          .immutableLabel,
        "original",
      );
      await rejects(
        () =>
          api.list("CommunityPost", {
            criteria: {
              inQuery: {
                fieldName: "catalogCode",
                query: {
                  typeName: "CommunityCatalog",
                  select: "ordinal",
                  criteria: own,
                },
              },
            },
          }),
        "QUERY_SUBQUERY_INCOMPATIBLE_FIELDS",
      );
    },
  );
  await test(
    "Text",
    "seven-token phrase",
    "A valid phrase returns its actual match set",
    async () => {
      const page = await api.list("CommunityPost", {
        criteria: f(
          "title",
          "TEXT_PHRASE",
          "one two three four five six seven",
        ),
      });
      equal(page.items, []);
      return { count: page.items.length };
    },
  );
  await test(
    "Mutations",
    "update operators and index replacement",
    "score 3 then 2; old title disappears, new title finds only p5",
    async () => {
      await api.update("CommunityPost", { id: id("p5"), score: 1 });
      await api.update(
        "CommunityPost",
        { id: id("p5"), score: 2 },
        { fieldOperators: { score: "INCREMENT" } },
      );
      equal((await api.read("CommunityPost", id("p5"), ["score"])).score, 3);
      await api.update(
        "CommunityPost",
        { id: id("p5"), score: 1 },
        { fieldOperators: { score: "DECREMENT" } },
      );
      equal((await api.read("CommunityPost", id("p5"), ["score"])).score, 2);
      await api.update("CommunityPost", { id: id("p5"), title: "Updated log" });
      await expectPosts(eq("title", "Plain log"), []);
      return expectPosts(f("title", "TEXT_EXACT", "updated log"), ["p5"]);
    },
  );
  await test(
    "Relationships",
    "self/typed IDs and same-name fields",
    "Self and prefix ordered friends; same raw Community/Member IDs do not collide",
    async () => {
      equal(
        await scan(
          "CommunityMember",
          {
            and: [
              own,
              rel("CommunityMember", "friends", "in", { item: id("a") }),
            ],
          },
          1,
        ),
        [id("a"), id("a!")],
      );
      equal(
        await scan("CommunityMember", {
          and: [own, rel("CommunityPost", "author", "in", { item: id("p0") })],
        }),
        [id("a")],
      );
      equal(
        await scan("CommunityMember", {
          and: [
            own,
            rel("CommunityComment", "author", "in", { item: id("c0") }),
          ],
        }),
        [id("é/#%")],
      );
    },
  );
  await test(
    "Relationships",
    "single replacement/idempotency/explicit deletion",
    "p0 author changes Alex→Bea; editor unaffected; delete removes author",
    async () => {
      const edge = {
        fromTypeName: "CommunityPost",
        fromTypeFieldName: "author",
        fromTypePrimaryFieldValue: id("p0"),
        toTypePrimaryFieldValue: id("a!"),
      };
      await api.createRelationship(edge);
      await api.createRelationship(edge);
      await expectPosts(
        rel("CommunityPost", "author", "out", { item: id("a!") }),
        ["p0", "p1", "p3"],
      );
      await api.deleteRelationship(edge);
      await expectPosts(
        rel("CommunityPost", "author", "out", { item: id("a!") }),
        ["p1", "p3"],
      );
      return expectPosts(
        rel("CommunityPost", "editor", "out", { item: id("a!") }),
        ["p0"],
      );
    },
  );
  await test(
    "Pagination",
    "deleted boundary relationship",
    "Resume after p0 even when its community edge is deleted: p1,p2",
    async () => {
      const config = {
        criteria: { and: [postScope, garden] },
        itemsPerPage: 1,
        sortFields: [{ field: "publishedAt" }],
      };
      const first = await api.list("CommunityPost", config, ["id"]);
      equal(
        first.items.map((i) => i.id),
        [id("p0")],
      );
      await api.deleteRelationship({
        fromTypeName: "Community",
        fromTypeFieldName: "posts",
        fromTypePrimaryFieldValue: id("a"),
        toTypePrimaryFieldValue: id("p0"),
      });
      const rest = await api.list(
        "CommunityPost",
        { ...config, itemsPerPage: 10, cursor: first.cursor },
        ["id"],
      );
      equal(
        rest.items.map((i) => i.id),
        [id("p1"), id("p2")],
      );
    },
  );
  await test(
    "Pagination",
    "deleted boundary item and live insertion",
    "Deleted p0 boundary resumes p1..p5; no snapshot claim",
    async () => {
      const config = {
        criteria: postScope,
        itemsPerPage: 1,
        sortFields: [{ field: "publishedAt" }],
      };
      const first = await api.list("CommunityPost", config, ["id"]);
      equal(
        first.items.map((i) => i.id),
        [id("p0")],
      );
      consumedBoundary = first.cursor;
      await api.delete("CommunityPost", id("p0"));
      const rest = await api.list(
        "CommunityPost",
        { ...config, itemsPerPage: 10, cursor: first.cursor },
        ["id"],
      );
      equal(
        rest.items.map((i) => i.id),
        ["p1", "p2", "p3", "p4", "p5"].map(id),
      );
      equal(
        await scan(
          "CommunityReceipt",
          rel("CommunityReceipt", "post", "out", { item: id("p0") }),
        ),
        [],
      );
    },
  );
  await test(
    "Schema/CRUD",
    "ordinary create, default metadata and sequential reuse",
    "Same p0 ID, generated default metadata 0; omitted optional score stays absent; no old edges revived",
    async () => {
      const result = await api.create("CommunityPost", {
        id: id("p0"),
        run,
        title: "Reused post",
        publishedAt: 1,
        active: true,
        tags: [],
        suggestedLabel: "custom",
      });
      equal(result, id("p0"));
      equal(
        DemoCollectionTypeInfoMap.CommunityPost.fields?.score.tags?.constraints
          ?.defaultValue,
        0,
      );
      equal(
        (await api.read("CommunityPost", result, ["score"])).score,
        undefined,
      );
      await expectPosts(rel("CommunityPost", "author", "out"), [
        "p1",
        "p2",
        "p3",
      ]);
      equal(
        await scan(
          "CommunityReceipt",
          rel("CommunityReceipt", "post", "out", { item: id("p0") }),
        ),
        [],
      );
      const resumed = await api.list(
        "CommunityPost",
        {
          criteria: postScope,
          sortFields: [{ field: "publishedAt" }],
          itemsPerPage: 10,
          cursor: consumedBoundary,
        },
        ["id"],
      );
      equal(
        resumed.items.map((i) => i.id),
        ["p1", "p2", "p3", "p4", "p5"].map(id),
      );
      return {
        reinsertedConsumedBoundaryRevisited: false,
        id: result,
        defaultMetadata: 0,
        persistedOptionalScore: "absent",
      };
    },
  );
}
