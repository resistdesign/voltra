import { ComparisonOperators as Op } from "../../src/common/SearchTypes";
import {
  TypeInfoORMService,
  type TypeInfoORMServiceConfig,
} from "../../src/api/ORM/TypeInfoORMService";
import { fixtureManifest } from "./fixtures";
import { equal, ConfirmationReport } from "./report";

/** Fixed alternate schema used by the scenario and reconstructible recovery. */
export function mappedFixtureORM(config: TypeInfoORMServiceConfig) {
  const fields = structuredClone(config.indexing!.fieldsByType!);
  fields.CommunityPost.catalogCode.field = "catalog_code";
  fields.CommunityCatalog.code.field = "sku";
  return new TypeInfoORMService({
    ...config,
    indexing: { ...config.indexing!, fieldsByType: fields },
  });
}

/** Targeted physical mapping exercise using actual canonical rows, restored through ordinary maintenance. */
export async function mappedScalarScenario(
  config: TypeInfoORMServiceConfig,
  run: string,
) {
  const m = fixtureManifest(run),
    normal = new TypeInfoORMService(config);
  const mapped = mappedFixtureORM(config);
  const rows = m.rows.filter(
    (r) =>
      r.type === "CommunityCatalog" ||
      (r.type === "CommunityPost" &&
        ["p0", "p2", "p4"].map(m.id).includes(r.item.id)),
  );
  for (const row of rows) {
    const current = await normal.read(row.type, row.item.id, ["id", "run"]);
    equal(current.run, run);
    equal(current.id, row.item.id);
  }
  try {
    for (const row of rows)
      await mapped.reindexStoredItem(row.type, row.item.id);
    const result = await mapped.list(
      "CommunityPost",
      {
        criteria: {
          and: [
            { fieldName: "run", operator: Op.EQUALS, value: run },
            {
              inQuery: {
                fieldName: "catalogCode",
                query: {
                  typeName: "CommunityCatalog",
                  select: "code",
                  criteria: {
                    and: [
                      { fieldName: "run", operator: Op.EQUALS, value: run },
                      { fieldName: "active", operator: Op.EQUALS, value: true },
                    ],
                  },
                },
              },
            },
          ],
        },
        itemsPerPage: 10,
      },
      ["id"],
    );
    equal(
      result.items.map((i) => i.id),
      ["p0", "p2", "p4"].map(m.id),
    );
    return {
      mapped: ["catalog_code", "sku"],
      ids: result.items.map((i) => i.id),
    };
  } finally {
    for (const row of rows) {
      await mapped.removeItemIndexes(row.type, row.item);
      await normal.reindexStoredItem(row.type, row.item.id);
    }
  }
}
export async function rootFirstScalarScenario(
  config: TypeInfoORMServiceConfig,
  run: string,
) {
  const m = fixtureManifest(run),
    fields = structuredClone(config.indexing!.fieldsByType!);
  delete fields.CommunityPost.catalogCode.exact;
  const orm = new TypeInfoORMService({
    ...config,
    indexing: { ...config.indexing!, fieldsByType: fields },
  });
  const result = await orm.list(
    "CommunityPost",
    {
      criteria: {
        and: [
          { fieldName: "publishedAt", operator: Op.GREATER_THAN, value: 0 },
          { fieldName: "run", operator: Op.EQUALS, value: run },
          {
            inQuery: {
              fieldName: "catalogCode",
              query: {
                typeName: "CommunityCatalog",
                select: "code",
                criteria: {
                  and: [
                    { fieldName: "run", operator: Op.EQUALS, value: run },
                    { fieldName: "active", operator: Op.EQUALS, value: true },
                  ],
                },
              },
            },
          },
        ],
      },
      itemsPerPage: 10,
      sortFields: [{ field: "publishedAt" }],
    },
    ["id"],
  );
  equal(
    result.items.map((i) => i.id),
    ["p0", "p2", "p4"].map(m.id),
  );
  return result.items.map((i) => i.id);
}

/** Native seek capability may change the chosen plan without changing the emitted logical position. */
export async function planChangeScenario(
  config: TypeInfoORMServiceConfig,
  run: string,
) {
  const m = fixtureManifest(run);
  const criteria: any = {
    and: [
      { fieldName: "run", operator: Op.EQUALS, value: run },
      { fieldName: "publishedAt", operator: Op.GREATER_THAN, value: 0 },
      {
        inQuery: {
          fieldName: "catalogCode",
          query: {
            typeName: "CommunityCatalog",
            select: "code",
            criteria: {
              and: [
                { fieldName: "run", operator: Op.EQUALS, value: run },
                { fieldName: "active", operator: Op.EQUALS, value: true },
              ],
            },
          },
        },
      },
    ],
  };
  const first = new TypeInfoORMService(config);
  const indexing = config.indexing!;
  const second = new TypeInfoORMService({
    ...config,
    indexing: {
      ...indexing,
      backend: {
        ...indexing.backend,
        values: { ...indexing.backend.values, supportsSeek: undefined },
      },
    },
  });
  const query = {
    criteria,
    sortFields: [{ field: "publishedAt" }],
    itemsPerPage: 2,
  };
  const page = await first.list("CommunityPost", query, ["id"]);
  equal(
    page.items.map((i) => i.id),
    ["p0", "p2"].map(m.id),
  );
  if (!page.cursor) throw new Error("MISSING_PLAN_CHANGE_POSITION");
  const resumed = await second.list(
    "CommunityPost",
    { ...query, cursor: page.cursor },
    ["id"],
  );
  equal(
    resumed.items.map((i) => i.id),
    [m.id("p4")],
  );
  return {
    before: page.items.map((i) => i.id),
    after: resumed.items.map((i) => i.id),
    positionVersion: JSON.parse(page.cursor).version,
  };
}
