import { qualifyIndexField } from "../../../Indexing/fieldQualification";
import { typeIdentityField } from "../../../Indexing/typeIdentity";
import { createCrossTypeFixture } from "./CrossTypeCriteria.test-utils";
import { TypeInfoORMService } from "../../TypeInfoORMService";
import { getTypeInfoORMIndexingConfigFromTypeInfoMap } from "../../getTypeInfoORMIndexingConfigFromTypeInfoMap";
import {
  ComparisonOperators as Op,
  type SearchCriteria,
  type ListItemsConfig,
} from "../../../../common/SearchTypes";

const kinds = ["memory", "dynamo", "s3", "canonical"] as const;
const eq = (fieldName: string, value: any): SearchCriteria => ({
  fieldName,
  operator: Op.EQUALS,
  value,
});
const rel = (
  fromTypeName: string,
  fieldName: string,
  item: string | number,
  direction: "out" | "in" = "out",
): SearchCriteria => ({
  related: { fromTypeName, fieldName, direction, item },
});
const edge = (
  from: string | number,
  target: string | number,
  field = "manager",
  type = "Contact",
) => ({
  fromTypeName: type,
  fromTypeFieldName: field,
  fromTypePrimaryFieldValue: from,
  toTypePrimaryFieldValue: target,
});
const rejected = async (action: () => Promise<unknown>) => {
  try {
    await action();
    return false;
  } catch {
    return true;
  }
};
type Fixture = Awaited<ReturnType<typeof createCrossTypeFixture>>;
const reconfigure = (f: Fixture) => {
  f.config.indexing = getTypeInfoORMIndexingConfigFromTypeInfoMap(f.map, {
    ...f.config.indexing,
  });
};
const reference = (typeReference: string, array = false) => ({
  type: "string" as const,
  optional: true,
  readonly: false,
  array,
  typeReference,
});
const collect = async (
  f: Fixture,
  type: string,
  config: ListItemsConfig,
  pageSize = 1,
) => {
  const ids: Array<string | number> = [],
    tokens: string[] = [];
  let cursor = config.cursor;
  do {
    const page = await f
      .orm()
      .list(type, { ...config, itemsPerPage: pageSize, cursor }, ["id"]);
    ids.push(...page.items.map((item) => item.id as string | number));
    if (page.cursor) tokens.push(page.cursor);
    if (page.cursor && page.cursor === cursor)
      throw new Error("Review regression did not advance");
    cursor = page.cursor;
  } while (cursor);
  return { ids, tokens };
};
const prefixIds = [
  "a",
  "a!",
  'a"',
  "a#",
  "a%",
  "a/",
  "a\\",
  "aé",
  "a🙂",
  "a'",
  "a(",
  "a)",
  "a*",
  "aa",
  "a~",
];

/** Exact logical member order, independent of complete canonical authority-key ordering. */
export const runCanonicalLogicalMemberOrder = async () => {
  const results: Array<Record<string, boolean>> = [];
  for (const kind of kinds) {
    const f = await createCrossTypeFixture(kind);
    f.map.Numeric.fields!.manager = reference("Contact");
    reconfigure(f);
    await f.orm().create("Contact", { id: "M", rank: 100 });
    await f.orm().create("Car", { id: "M", rank: 100 });
    for (let i = 0; i < prefixIds.length; i++) {
      const id = prefixIds[i];
      await f.orm().create("Contact", { id, rank: i % 3, code: "prefix" });
      await f.orm().create("Contractor", { id });
      await f.orm().create("Qualified.Type/é", { id });
      await f.orm().createRelationship(edge(id, "M"));
      await f.orm().createRelationship(edge(id, "M", "mentors"));
      await f.orm().createRelationship(edge(id, "M", "cars"));
      await f.orm().createRelationship(edge(id, "M", "manager", "Contractor"));
      await f
        .orm()
        .createRelationship(edge(id, "M", "field.name#", "Qualified.Type/é"));
    }
    for (const id of [0, 1, 2, 10, 11, 20, 100]) {
      await f.orm().create("Numeric", { id });
      await f.orm().createRelationship(edge(id, "M", "manager", "Numeric"));
    }
    // Larger than maxSortCandidates: a claimed ordered inverse source must
    // genuinely seek its members, rather than fall back to a root-domain walk.
    const terms = f.config.indexing.backend.values.terms,
      termQuery = terms.query.bind(terms);
    terms.query = async (field, mode, value, options) => {
      if (
        ["Contact", "Numeric", "Qualified.Type/é"].some(
          (type) => field === typeIdentityField(type),
        )
      )
        throw new Error(
          "Logical member regression fell back to root identity enumeration",
        );
      return termQuery(field, mode, value, options);
    };
    const ordinary = await collect(f, "Contact", {
      criteria: rel("Contact", "manager", "M"),
    });
    const multiple = await collect(
      f,
      "Contact",
      { criteria: rel("Contact", "mentors", "M") },
      4,
    );
    const distinctTarget = await collect(
      f,
      "Contact",
      { criteria: rel("Contact", "cars", "M") },
      3,
    );
    const qualified = await collect(
      f,
      "Qualified.Type/é",
      { criteria: rel("Qualified.Type/é", "field.name#", "M") },
      2,
    );
    const numeric = await collect(f, "Numeric", {
      criteria: rel("Numeric", "manager", "M"),
    });
    const tokensLogical = ordinary.tokens.every((token) => {
      const p = JSON.parse(token);
      return (
        p.version === 3 &&
        Object.keys(p).sort().join() === "after,query,version" &&
        Object.keys(p.after).sort().join() === "id,order" &&
        prefixIds.includes(p.after.id) &&
        !token.includes("r2#")
      );
    });
    const first = ordinary.tokens[0];
    const wrongScope = await rejected(() =>
      f.orm().list("Contact", {
        criteria: rel("Contact", "mentors", "M"),
        cursor: first,
      }),
    );
    await f.orm().deleteRelationship(edge("a", "M"));
    const resumed = await collect(
      f,
      "Contact",
      { criteria: rel("Contact", "manager", "M"), cursor: first },
      2,
    );
    await f.orm().createRelationship(edge("M", "M"));
    const self = await collect(f, "Contact", {
      criteria: { and: [eq("id", "M"), rel("Contact", "manager", "M")] },
    });
    // Distinct root union is driven by the same native logical source contract.
    const union = await collect(
      f,
      "Contact",
      { criteria: { or: [rel("Contact", "manager", "M"), eq("id", "a")] } },
      3,
    );
    const expectedUnion = ["M", ...prefixIds];
    const expected = prefixIds.join();
    results.push({
      ordered:
        ordinary.ids.join() === expected &&
        multiple.ids.join() === expected &&
        distinctTarget.ids.join() === expected &&
        qualified.ids.join() === expected,
      numeric: numeric.ids.join() === "0,1,10,100,11,2,20",
      tokensLogical,
      wrongScope,
      absentBoundary: resumed.ids.join() === prefixIds.slice(1).join(),
      self: self.ids.join() === "M",
      union: union.ids.join() === expectedUnion.join(),
    });
  }
  return {
    memory: results[0],
    parity: results.every(
      (r) => JSON.stringify(r) === JSON.stringify(results[0]),
    ),
  };
};

/** Unrelated definitions/directions at the same endpoint do not increase scoped inverse lookup work. */
export const runCanonicalScopedMemberCost = async () => {
  const results = [];
  for (const kind of kinds) {
    const samples = [];
    for (const unrelated of [0, 1000]) {
      const f = await createCrossTypeFixture(kind);
      await f.orm().create("Contact", { id: "M", rank: 10 });
      for (const id of ["a", "a!"]) {
        await f.orm().create("Contact", { id, rank: 10 });
        await f.orm().createRelationship(edge(id, "M"));
      }
      for (let i = 0; i < unrelated; i++) {
        const id = `unrelated-${i}`;
        await f.orm().create("Contact", { id, rank: 100 });
        await f.orm().createRelationship(edge(id, "M", "mentors"));
        await f.orm().createRelationship(edge("M", id, "mentors"));
      }
      let memberPages = 0,
        memberRows = 0;
      const seek = f.canonical.listRelationshipMembers;
      f.canonical.listRelationshipMembers = async (...args) => {
        memberPages++;
        const page = await seek(...args);
        memberRows += page.evaluatedCount;
        return page;
      };
      f.canonical.listIncidentRelationships = async () => {
        throw new Error("Inverse query scanned incident authority");
      };
      f.canonical.listItemsByIdentity = async () => {
        throw new Error("Inverse query scanned canonical graph");
      };
      f.reset();
      const result = await collect(
        f,
        "Contact",
        { criteria: rel("Contact", "manager", "M") },
        3,
      );
      samples.push({
        ...f.metrics,
        memberPages,
        memberRows,
        exact: result.ids.join() === "a,a!",
      });
    }
    results.push(
      samples[0].exact &&
        JSON.stringify(samples[0]) === JSON.stringify(samples[1]),
    );
  }
  return {
    memory: results[0],
    dynamo: results[1],
    s3: results[2],
    canonical: results[3],
  };
};

/** Scoped memory member maps follow guarded canonical mutation and the existing Health repair lifecycle. */
export const runCanonicalMemberLifecycle = async () => {
  const f = await createCrossTypeFixture("canonical");
  for (const id of ["M", "other", "a!"])
    await f.orm().create("Contact", { id, rank: 10 });
  const relationship = edge("a!", "M");
  await f.orm().createRelationship(relationship);
  const driver = f.canonical;
  const scope = {
    fromTypeName: "Contact",
    fieldName: "manager",
    toTypeName: "Contact",
    multiple: false,
    direction: "in" as const,
    entityId: "M",
  };
  const observed = (await driver.listRelationshipMembers(scope, { limit: 4 }))
    .members[0].item;
  driver.relationshipMembers.clear();
  await f.drainHealth(false);
  const preview =
    (await driver.listRelationshipMembers(scope, { limit: 4 })).members
      .length === 0;
  await f.drainHealth();
  const repaired =
    (await driver.listRelationshipMembers(scope, { limit: 4 })).members[0]
      ?.id === "a!";
  const location = [...driver.relationshipMembers.values()].find(
    (index) => index.get("a!")?.recordId === observed.id,
  )!;
  location.set("a!", { id: "a!", recordId: "wrong" });
  await f.drainHealth();
  const mismatchRepaired =
    (await driver.listRelationshipMembers(scope, { limit: 4 })).members[0]
      ?.id === "a!";
  await f.orm().createRelationship(edge("a!", "other"));
  const stale = await driver.inspectRelationshipEndpointIndex(observed, true);
  const replacementSafe =
    !stale.repaired &&
    !(await driver.listRelationshipMembers(scope, { limit: 4 })).members.length;
  await f.orm().deleteRelationship(edge("a!", "other"));
  const explicitGone = !(
    await driver.listRelationshipMembers(
      { ...scope, entityId: "other" },
      { limit: 4 },
    )
  ).members.length;
  await f.orm().createRelationship(relationship);
  await f.orm().delete("Contact", "M");
  await f.orm().create("Contact", { id: "M", rank: 10 });
  await f.drainHealth();
  const noReuse = !(await driver.listRelationshipMembers(scope, { limit: 4 }))
    .members.length;
  return {
    preview,
    repaired,
    mismatchRepaired,
    replacementSafe,
    explicitGone,
    noReuse,
  };
};

/** Nested expansion and compound exact sort use logical members; unordered custom discovery falls back truthfully. */
export const runCanonicalMemberPlanComposition = async () => {
  const results = [];
  for (const kind of kinds) {
    const f = await createCrossTypeFixture(kind);
    for (const [i, id] of ["M", "small", "a", "a!", "aa"].entries())
      await f.orm().create("Contact", { id, rank: i, code: "prefix" });
    for (const id of ["a", "a!", "aa"])
      await f.orm().createRelationship(edge(id, "M"));
    for (const id of ["a", "a!"])
      await f.orm().createRelationship(edge(id, "small", "mentors"));
    const nested = await collect(
      f,
      "Contact",
      {
        criteria: {
          related: {
            fromTypeName: "Contact",
            fieldName: "manager",
            direction: "out",
            criteria: eq("id", "M"),
          },
        },
      },
      2,
    );
    const compound = await collect(
      f,
      "Contact",
      {
        criteria: rel("Contact", "mentors", "small"),
        sortFields: [{ field: "rank", reverse: true }, { field: "code" }],
      },
      1,
    );
    let custom = true,
      unsupported = true;
    if (kind === "canonical") {
      (f.canonical as any).listRelationshipMembers = undefined;
      const fallback = await collect(
        f,
        "Contact",
        { criteria: rel("Contact", "manager", "M") },
        1,
      );
      custom = fallback.ids.join() === "a,a!,aa";
      unsupported = await rejected(() =>
        f.orm().list("Contact", {
          criteria: rel("Contact", "manager", "M"),
          sortFields: [{ field: "rank" }, { field: "code" }],
        }),
      );
    }
    results.push(
      nested.ids.join() === "a,a!,aa" &&
        compound.ids.join() === "a!,a" &&
        custom &&
        unsupported,
    );
  }
  return {
    memory: results[0],
    dynamo: results[1],
    s3: results[2],
    canonical: results[3],
  };
};

const scalarField = (type: "string" | "number" | "boolean") => ({
  type,
  array: false,
  optional: true,
  readonly: false,
  tags: { indexed: { exact: true } },
});
const scalarQuery = (
  fieldName = "code",
  select = "code",
  criteria: SearchCriteria = eq("flag", true),
  typeName = "Contact",
): SearchCriteria => ({
  inQuery: { fieldName, query: { typeName, select, criteria } },
});
const scalarFixture = async (kind: (typeof kinds)[number]) => {
  const f = await createCrossTypeFixture(kind);
  for (const type of ["Contact", "Car"]) {
    f.map[type].fields!.flag = scalarField("boolean");
    f.map[type].fields!.amount = scalarField("number");
  }
  reconfigure(f);
  return f;
};

/** Selective scalar membership uses native source/root exact seeks, with constant actual work as unrelated roots grow. */
export const runSelectiveScalarCost = async () => {
  const results = [];
  for (const kind of kinds) {
    const samples = [];
    for (const unrelated of [0, 1000]) {
      const f = await scalarFixture(kind);
      f.config.indexing.limits = {
        ...f.config.indexing.limits,
        maxBackendPages: 48,
        maxCandidates: 80,
        maxSortCandidates: 4,
      };
      await f.orm().create("Contact", {
        id: "catalog-z",
        rank: 0,
        code: "needle",
        flag: true,
      });
      for (let i = 1; i <= 3; i++)
        await f.orm().create("Car", {
          id: `zz-${i}`,
          code: "needle",
          rank: i === 3 ? 11 : 10,
        });
      for (let i = 0; i < unrelated; i++)
        await f.orm().create("Car", {
          id: `a-unrelated-${String(i).padStart(4, "0")}`,
          code: `no-${i}`,
          rank: 1000 + i,
        });
      let canonicalBatches = 0,
        canonicalRows = 0,
        termRows = 0,
        termQueries = 0,
        rootEquals = 0;
      for (const type of ["Contact", "Car"]) {
        const read = f.drivers[type].readItems!;
        f.drivers[type].readItems = async (...args) => {
          canonicalBatches++;
          const rows = await read(...args);
          canonicalRows += rows.size;
          return rows;
        };
        f.drivers[type].listItems = async () => {
          throw new Error("Selective scalar used canonical scan");
        };
        f.drivers[type].listItemsByIdentity = async () => {
          throw new Error("Selective scalar walked canonical roots");
        };
      }
      const terms = f.config.indexing.backend.values.terms,
        query = terms.query.bind(terms);
      terms.query = async (field, mode, value, options) => {
        if (field === typeIdentityField("Car"))
          throw new Error("Selective scalar walked root universe");
        termQueries++;
        if (field === qualifyIndexField("Car", "code")) rootEquals++;
        const page = await query(field, mode, value, options);
        termRows += page.candidateIds.length;
        return page;
      };
      for (const method of ["all", "between", "gte", "lte"] as const) {
        const ranges = f.config.indexing.backend.values.ranges as any,
          read = ranges[method].bind(ranges);
        ranges[method] = async (field: string, ...args: any[]) => {
          if (field === qualifyIndexField("Car", "rank"))
            throw new Error("Selective scalar walked root order");
          return read(field, ...args);
        };
      }
      f.reset();
      const identity = await collect(f, "Car", { criteria: scalarQuery() }, 2);
      const ordered = await collect(
        f,
        "Car",
        {
          criteria: scalarQuery(),
          sortFields: [{ field: "rank", reverse: true }],
        },
        2,
      );
      const compound = await collect(
        f,
        "Car",
        {
          criteria: scalarQuery(),
          sortFields: [{ field: "rank", reverse: true }, { field: "code" }],
        },
        2,
      );
      samples.push({
        provider: { ...f.metrics },
        canonicalBatches,
        canonicalRows,
        termRows,
        termQueries,
        rootEquals,
        exact:
          identity.ids.join() === "zz-1,zz-2,zz-3" &&
          ordered.ids.join() === "zz-3,zz-2,zz-1" &&
          compound.ids.join() === "zz-3,zz-2,zz-1",
      });
    }
    results.push(
      samples[0].exact &&
        samples[0].provider.writes === 0 &&
        samples[0].rootEquals > 0 &&
        samples[0].canonicalRows < 80 &&
        samples[0].termRows < 128 &&
        JSON.stringify(samples[0]) === JSON.stringify(samples[1]),
    );
  }
  return {
    memory: results[0],
    dynamo: results[1],
    s3: results[2],
    canonical: results[3],
  };
};

/** Broad projections use a bounded expansion probe then native root ordering; selective outer AND still drives. */
export const runBroadScalarPlanSelection = async () => {
  const results: Array<Record<string, boolean>> = [];
  for (const kind of kinds) {
    const f = await scalarFixture(kind);
    f.config.indexing.limits = {
      ...f.config.indexing.limits,
      maxBackendPages: 80,
      maxCandidates: 256,
      maxSortCandidates: 4,
    };
    for (let i = 0; i < 1001; i++)
      await f.orm().create("Contact", {
        id: `catalog-${String(i).padStart(4, "0")}`,
        rank: i,
        flag: true,
        code: `v-${i}`,
      });
    for (const id of ["zz-1", "zz-2"])
      await f.orm().create("Car", { id, code: "v-1000", rank: 9001 });
    let sourceRows = 0,
      sourceIdentityRows = 0,
      rootRanges = 0,
      expansionSeeks = 0;
    const values = f.config.indexing.backend.values,
      terms = values.terms.query.bind(values.terms);
    values.terms.query = async (field, mode, value, options) => {
      if (field === qualifyIndexField("Car", "code")) expansionSeeks++;
      const page = await terms(field, mode, value, options);
      if (field === qualifyIndexField("Contact", "flag"))
        sourceRows += page.candidateIds.length;
      if (field === typeIdentityField("Contact"))
        sourceIdentityRows += page.candidateIds.length;
      return page;
    };
    for (const method of ["all", "between", "gte", "lte"] as const) {
      const ranges = values.ranges as any,
        read = ranges[method].bind(ranges);
      ranges[method] = async (field: string, ...args: any[]) => {
        if (field === qualifyIndexField("Car", "rank")) rootRanges++;
        return read(field, ...args);
      };
    }
    const ordered = await collect(
      f,
      "Car",
      {
        criteria: scalarQuery(),
        sortFields: [{ field: "rank", reverse: true }],
      },
      1,
    );
    const boundedFallback =
      ordered.ids.join() === "zz-2,zz-1" &&
      rootRanges > 0 &&
      sourceRows < 192 &&
      expansionSeeks > 0;
    await f.drivers.Contact.updateItem("catalog-1000", {
      note: "selective unsupported",
    });
    rootRanges = 0;
    const sparseScan = await collect(
      f,
      "Car",
      {
        criteria: scalarQuery(
          "code",
          "code",
          eq("note", "selective unsupported"),
        ),
        sortFields: [{ field: "rank", reverse: true }],
      },
      1,
    );
    const scanCostFallback =
      sparseScan.ids.join() === "zz-2,zz-1" &&
      rootRanges > 0 &&
      sourceIdentityRows > 0 &&
      sourceIdentityRows < 128;
    sourceRows = rootRanges = expansionSeeks = 0;
    const outer = await collect(
      f,
      "Car",
      { criteria: { and: [eq("id", "zz-1"), scalarQuery()] } },
      1,
    );
    const outerDrives =
      outer.ids.join() === "zz-1" &&
      expansionSeeks === 0 &&
      rootRanges === 0 &&
      sourceRows <= 4;
    // Removing the root exact capability must retain supported root-first semantics.
    delete f.config.indexing.fieldsByType!.Car.code;
    const noRootIndex = await collect(
      f,
      "Car",
      {
        criteria: scalarQuery(),
        sortFields: [{ field: "rank", reverse: true }],
      },
      1,
    );
    const stillSupported = noRootIndex.ids.join() === "zz-2,zz-1";
    const limited = new TypeInfoORMService({
      ...f.config,
      indexing: {
        ...f.config.indexing,
        limits: { ...f.config.indexing.limits, maxBackendPages: 1 },
      },
    });
    const exhaustion =
      (await failureCode(() =>
        limited.list("Car", { criteria: scalarQuery() }),
      )) === "INDEX_QUERY_BUDGET_EXCEEDED";
    const unsupported =
      (await failureCode(() =>
        f.orm().list("Car", {
          criteria: scalarQuery(),
          sortFields: [{ field: "rank" }, { field: "code" }],
        }),
      )) === "INDEX_QUERY_UNSUPPORTED_ORDER";
    results.push({
      boundedFallback,
      outerDrives,
      scanCostFallback,
      stillSupported,
      exhaustion,
      unsupported,
    });
  }
  return {
    memory: results[0],
    parity: results.every(
      (r) => JSON.stringify(r) === JSON.stringify(results[0]),
    ),
  };
};

/** Native mapped scalar expansion uses verified projections with strict types, primary points, false/zero/empty and Unicode equality. */
export const runScalarProjectionEvidence = async () => {
  const results: Array<Record<string, boolean>> = [];
  for (const kind of kinds) {
    const f = await scalarFixture(kind);
    f.config.indexing.limits = {
      ...f.config.indexing.limits,
      maxSortCandidates: 32,
    };
    f.config.indexing.fieldsByType!.Car.code.field = "alias/external.code";
    f.config.indexing.fieldsByType!.Contact.code.field = "alias/catalog.code";
    // Adopt the changed physical mapping through the ordinary index writer.
    for (const [type, ids] of [
      ["Contact", ["a", "b", "c", "same"]],
      ["Car", ["x", "y", "z", "same", "w"]],
    ] as const)
      for (const id of ids)
        await f
          .orm()
          .indexItemIndexes(type, await f.drivers[type].readItem(id));
    const values = ["", "A", "a", "é"];
    for (let i = 0; i < values.length; i++) {
      await f.orm().create("Contact", {
        id: `edge-${i}`,
        code: values[i],
        flag: true,
        rank: 1,
      });
      await f.orm().create("Car", { id: `r${i}`, code: values[i], rank: 1 });
    }
    for (let i = 0; i < 6; i++)
      await f
        .orm()
        .create("Contact", { id: `dup-${i}`, code: "", flag: true, rank: 1 });
    for (const [id, code] of [
      ["r-notCase", "É"],
      ["r-notNorm", "e\u0301"],
      ["forged", "forged"],
      ["ghost", "ghost"],
      ["typed", "typed"],
    ])
      await f.orm().create("Car", { id, code, rank: 1 });
    await f.orm().create("Contact", {
      id: "bad-projection",
      code: "forged",
      flag: true,
      rank: 1,
    });
    await f.drivers.Contact.updateItem("bad-projection", { code: 123 });
    await f
      .orm()
      .create("Contact", { id: "missing", code: "ghost", flag: true, rank: 1 });
    await f.drivers.Contact.deleteItem("missing");
    await f.drivers.Contact.updateItem(0, { id: 0, code: "typed", flag: true });
    await f.config.indexing.backend.valueWriter!.write(
      0,
      {
        [qualifyIndexField("Contact", "flag")]: true,
        [qualifyIndexField("Contact", "alias/catalog.code")]: "typed",
      },
      { typeName: "Contact" },
    );
    await f.orm().create("Car", { id: "wrong-root", code: "A", rank: 1 });
    await f.drivers.Car.updateItem("wrong-root", { code: 0 });
    const mapped = await collect(f, "Car", { criteria: scalarQuery() }, 2);
    const negative = await collect(f, "Car", {
      criteria: { and: [eq("id", "r-notNorm"), { not: scalarQuery() }] },
    });
    const forged = await collect(f, "Car", {
      criteria: { and: [eq("id", "forged"), scalarQuery()] },
    });
    await f.orm().create("Contact", {
      id: "bool-source",
      code: "bool-witness",
      flag: false,
      rank: 1,
    });
    await f.orm().create("Car", { id: "bool-root", flag: false, rank: 1 });
    const bool = await collect(f, "Car", {
      criteria: scalarQuery("flag", "flag", eq("code", "bool-witness")),
    });
    await f.orm().create("Contact", {
      id: "num-source",
      code: "num-witness",
      amount: 0,
      rank: 1,
    });
    await f.orm().create("Car", { id: "num-root", amount: 0, rank: 1 });
    const zero = await collect(f, "Car", {
      criteria: scalarQuery("amount", "amount", eq("code", "num-witness")),
    });
    await f
      .orm()
      .create("Car", { id: "primary-root", code: "edge-0", rank: 1 });
    const primarySource = await collect(f, "Car", {
      criteria: scalarQuery("code", "id", eq("id", "edge-0")),
    });
    for (const id of ["A", "a"]) await f.orm().create("Car", { id, rank: 1 });
    const primaryRoot = await collect(f, "Car", {
      criteria: scalarQuery("id"),
    });
    const empty = await collect(f, "Car", {
      criteria: scalarQuery("code", "code", eq("flag", false)),
    });
    const emptySource = await collect(f, "Car", {
      criteria: scalarQuery("code", "code", eq("code", "absent-source")),
    });
    await f.orm().create("Contact", {
      id: "text-bad",
      code: "text-bad",
      note: "silver wide owl",
      rank: 1,
    });
    await f.orm().create("Contact", {
      id: "text-good",
      code: "text-good",
      note: "silver owl",
      rank: 1,
    });
    for (const id of ["text-bad", "text-good"])
      await f.orm().create("Car", { id, code: id, rank: 1 });
    await f.config.indexing.backend.text!.writeDocument!(
      { id: "text-bad", note: "silver owl" },
      "id",
      "note",
      qualifyIndexField("Contact", "note"),
    );
    const text = await collect(f, "Car", {
      criteria: scalarQuery("code", "code", {
        fieldName: "note",
        operator: Op.TEXT_PHRASE,
        value: "silver owl",
      }),
    });
    const nested = await collect(f, "Car", {
      criteria: scalarQuery("code", "code", rel("Contact", "manager", "b")),
    });
    const relationToScalar = await collect(f, "Car", {
      criteria: {
        related: {
          fromTypeName: "Contact",
          fieldName: "cars",
          direction: "in",
          criteria: scalarQuery("code", "code", eq("code", "red"), "Car"),
        },
      },
    });
    const overlap = await collect(f, "Car", {
      criteria: {
        or: [
          scalarQuery("code", "code", eq("code", "A")),
          scalarQuery("code", "code", eq("code", "A")),
          eq("id", "r2"),
        ],
      },
    });
    results.push({
      mapped: mapped.ids.join() === "r0,r1,r2,r3",
      strictNegative: negative.ids.join() === "r-notNorm",
      forgedExcluded: !forged.ids.length,
      bool: bool.ids.join() === "bool-root",
      zero: zero.ids.join() === "num-root",
      primarySource: primarySource.ids.join() === "primary-root",
      primaryRoot: primaryRoot.ids.join() === "A,a",
      emptySets: !empty.ids.length && !emptySource.ids.length,
      text: text.ids.join() === "text-good",
      nested: nested.ids.join() === "x,z",
      relationToScalar: relationToScalar.ids.join() === "x,z",
      overlap: overlap.ids.join() === "r1,r2",
    });
  }
  return {
    memory: results[0],
    parity: results.every(
      (r) => JSON.stringify(r) === JSON.stringify(results[0]),
    ),
  };
};

/** Exact-to-ordered re-planning and large fan-out retain only emitted logical positions across fresh requests. */
export const runScalarPlanChangePositions = async () => {
  const results: Array<Record<string, boolean>> = [];
  for (const kind of kinds) {
    const f = await scalarFixture(kind);
    f.config.indexing.limits = {
      ...f.config.indexing.limits,
      maxSortCandidates: 4,
      maxBackendPages: 64,
      maxCandidates: 256,
    };
    const strategies: string[] = [];
    f.config.indexing.observability = {
      onListRoutingDecision: (event) => {
        if (event.plan) strategies.push(event.plan.executionStrategy);
      },
    };
    await f.orm().create("Contact", {
      id: "catalog-z",
      rank: 0,
      flag: true,
      code: "needle",
    });
    for (let i = 1; i <= 3; i++)
      await f.orm().create("Car", {
        id: `zz-${i}`,
        code: "needle",
        rank: i === 3 ? 11 : 10,
      });
    const config: ListItemsConfig = {
      criteria: scalarQuery(),
      sortFields: [{ field: "rank", reverse: true }],
      itemsPerPage: 1,
    };
    const first = await f.orm().list("Car", config, ["id"]);
    const firstStrategy = strategies.at(-1);
    const token = JSON.parse(first.cursor!);
    const logical =
      token.version === 3 &&
      Object.keys(token).sort().join() === "after,query,version" &&
      Object.keys(token.after).sort().join() === "id,order" &&
      token.after.id === "zz-3";
    for (let i = 0; i < 1001; i++)
      await f.orm().create("Contact", {
        id: `a-new-${String(i).padStart(4, "0")}`,
        code: `no-root-${i}`,
        rank: i,
        flag: true,
      });
    await f.orm().delete("Car", "zz-3");
    const remaining = await collect(
      f,
      "Car",
      { ...config, cursor: first.cursor },
      1,
    );
    const changed =
      firstStrategy === "boundedExact" &&
      strategies.at(-1) === "orderedIndexFirst";
    const wrong = await rejected(() =>
      f.orm().list("Car", {
        ...config,
        criteria: scalarQuery("code", "code", eq("code", "other")),
        cursor: first.cursor,
      }),
    );
    // A narrow projected set can still have a large root fan-out: root ordering
    // is required once the independent result domain exceeds its explicit bound.
    const big = await scalarFixture(kind);
    big.config.indexing.limits = {
      ...big.config.indexing.limits,
      maxSortCandidates: 4,
      maxBackendPages: 64,
      maxCandidates: 256,
    };
    await big
      .orm()
      .create("Contact", { id: "catalog", code: "fan", flag: true, rank: 0 });
    const expected: string[] = [];
    for (let i = 0; i < 129; i++) {
      const id = `root.${String(i).padStart(3, "0")}`;
      expected.unshift(id);
      await big
        .orm()
        .create("Car", { id, code: "fan", rank: Math.floor(i / 3) });
    }
    const fanout = await collect(
      big,
      "Car",
      {
        criteria: scalarQuery(),
        sortFields: [{ field: "rank", reverse: true }],
      },
      3,
    );
    const fanoutLogical = fanout.tokens.every((cursor) => {
      const p = JSON.parse(cursor);
      return (
        Object.keys(p).sort().join() === "after,query,version" &&
        Object.keys(p.after).sort().join() === "id,order" &&
        p.after.order.length === 1
      );
    });
    results.push({
      logical,
      changed,
      boundary:
        first.items[0]?.id === "zz-3" && remaining.ids.join() === "zz-2,zz-1",
      wrong,
      fanout:
        fanout.ids.join() === expected.join() &&
        new Set(fanout.ids).size === 129,
      fanoutLogical,
    });
  }
  return {
    memory: results[0],
    parity: results.every(
      (r) => JSON.stringify(r) === JSON.stringify(results[0]),
    ),
  };
};

const failureCode = async (action: () => Promise<unknown>) => {
  try {
    await action();
    return "none";
  } catch (error: any) {
    return error.code ?? error.message;
  }
};
/** Whole-tree TypeInfo checks precede either semijoin strategy; recursive failures share the same request budget. */
export const runScalarPreIOAndBudget = async () => {
  const f = await scalarFixture("memory");
  let io = 0;
  for (const driver of Object.values(f.drivers))
    for (const method of [
      "readItem",
      "readItems",
      "readItemStronglyConsistent",
      "listItems",
      "listItemsByIdentity",
    ] as const)
      (driver as any)[method] = async () => {
        io++;
        throw new Error("Forbidden query touched data");
      };
  f.config.indexing.backend.values.terms.query = async () => {
    io++;
    throw new Error("Forbidden query touched index");
  };
  const denied: boolean[] = [];
  f.map.Contact.fields!.code.tags = { deniedOperations: { READ: true } };
  denied.push(
    await rejected(() =>
      f.orm().list("Car", { criteria: { or: [eq("id", "x"), scalarQuery()] } }),
    ),
  );
  denied.push(
    await rejected(() =>
      f.orm().list("Car", { criteria: { not: scalarQuery() } }),
    ),
  );
  f.map.Contact.fields!.code.tags = {};
  f.map.Contact.fields!.id.tags = { deniedOperations: { READ: true } };
  denied.push(
    await rejected(() => f.orm().list("Car", { criteria: scalarQuery() })),
  );
  f.map.Contact.fields!.id.tags = {};
  f.map.Contact.tags = { deniedOperations: { READ: true } };
  denied.push(
    await rejected(() => f.orm().list("Car", { criteria: scalarQuery() })),
  );
  f.map.Contact.tags = {};
  f.map.Car.fields!.code.tags = { deniedOperations: { READ: true } };
  denied.push(
    await rejected(() => f.orm().list("Car", { criteria: scalarQuery() })),
  );
  f.map.Car.fields!.code.tags = {};
  f.map.Car.fields!.rank.tags = { deniedOperations: { READ: true } };
  denied.push(
    await rejected(() =>
      f.orm().list("Car", {
        criteria: scalarQuery(),
        sortFields: [{ field: "rank" }],
      }),
    ),
  );
  const allDenied = denied.every(Boolean) && io === 0;
  const codes = [];
  for (const kind of kinds) {
    const other = await scalarFixture(kind);
    other.config.indexing.limits = {
      ...other.config.indexing.limits,
      maxBackendPages: 8,
      maxSortCandidates: 2,
    };
    const nested = scalarQuery(
      "code",
      "code",
      scalarQuery("code", "code", eq("rank", 1), "Car"),
    );
    codes.push(
      await failureCode(() => other.orm().list("Car", { criteria: nested })),
    );
  }
  return {
    allDenied,
    sharedBudget: codes.every((code) => code === "INDEX_QUERY_BUDGET_EXCEEDED"),
  };
};

/** Broad exact outer scopes must not hide a sparse scalar expansion; verify native work and fresh-page positions. */
export const runScopedScalarConjunctionCost = async () => {
  const results = [];
  for (const kind of kinds) {
    const samples = [];
    for (const unrelated of [0, 1000]) {
      const f = await scalarFixture(kind);
      f.map.Car.fields!.scope = scalarField("string");
      reconfigure(f);
      f.config.indexing.limits = {
        ...f.config.indexing.limits,
        maxBackendPages: 48,
        maxCandidates: 80,
        maxSortCandidates: 4,
      };
      await f
        .orm()
        .create("Contact", {
          id: "catalog-z",
          rank: 0,
          code: "needle",
          flag: true,
        });
      for (const [id, scope, rank] of [
        ["zz-1", "own", 1],
        ["zz-2", "own", 1],
        ["zz-3", "own", 2],
        ["foreign", "other", 1],
      ] as const)
        await f.orm().create("Car", { id, scope, rank, code: "needle" });
      for (let n = 0; n < unrelated; n++)
        await f
          .orm()
          .create("Car", {
            id: `a-${String(n).padStart(4, "0")}`,
            scope: "own",
            rank: 0,
            code: "unrelated",
          });
      let rows = 0,
        rootWalks = 0;
      const terms = f.config.indexing.backend.values.terms,
        query = terms.query.bind(terms);
      terms.query = async (field, mode, value, paging) => {
        if (field === typeIdentityField("Car")) rootWalks++;
        const page = await query(field, mode, value, paging);
        rows += page.candidateIds.length;
        return page;
      };
      for (const method of ["all", "between", "gte", "lte"] as const) {
        const ranges = f.config.indexing.backend.values.ranges as any,
          read = ranges[method].bind(ranges);
        ranges[method] = async (field: string, ...args: any[]) => {
          if (field === qualifyIndexField("Car", "rank")) rootWalks++;
          return read(field, ...args);
        };
      }
      for (const type of ["Contact", "Car"]) {
        f.drivers[type].listItems = async () => {
          throw new Error("Scoped scalar used a canonical scan");
        };
        f.drivers[type].listItemsByIdentity = async () => {
          throw new Error("Scoped scalar walked canonical identities");
        };
      }
      f.reset();
      const criteria: SearchCriteria = {
        and: [eq("scope", "own"), scalarQuery()],
      };
      const identity = await collect(f, "Car", { criteria }, 2);
      const compound = await collect(
        f,
        "Car",
        {
          criteria,
          sortFields: [{ field: "rank", reverse: true }, { field: "code" }],
        },
        2,
      );
      const bounded = rows < 96 && rootWalks === 0 && f.metrics.writes === 0;
      await f.orm().delete("Car", "foreign");
      const overlap = await collect(
        f,
        "Car",
        {
          criteria: {
            or: [criteria, { and: [eq("scope", "own"), eq("id", "zz-2")] }],
          },
        },
        1,
      );
      const first = await f
        .orm()
        .list("Car", { criteria, itemsPerPage: 1 }, ["id"]);
      await f.orm().delete("Car", "zz-1");
      const resumed = await collect(
        f,
        "Car",
        { criteria, cursor: first.cursor },
        1,
      );
      samples.push({
        bounded,
        overlap: overlap.ids.join() === "zz-1,zz-2,zz-3",
        exact:
          identity.ids.join() === "zz-1,zz-2,zz-3" &&
          compound.ids.join() === "zz-3,zz-2,zz-1",
        position:
          first.items[0]?.id === "zz-1" && resumed.ids.join() === "zz-2,zz-3",
        logical: [...identity.tokens, ...compound.tokens].every((token) => {
          const value = JSON.parse(token);
          return (
            value.version === 3 &&
            Object.keys(value).sort().join() === "after,query,version"
          );
        }),
      });
    }
    results.push(
      samples.every((sample) => Object.values(sample).every(Boolean)),
    );
  }
  return {
    memory: results[0],
    dynamo: results[1],
    s3: results[2],
    canonical: results[3],
  };
};
