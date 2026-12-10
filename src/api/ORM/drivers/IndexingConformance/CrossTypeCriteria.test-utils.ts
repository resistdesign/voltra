import { typeIdentityField } from "../../../Indexing/typeIdentity";
import { StructuredDdbBackend } from "../DynamoDBDataItemDBDriver/Indexing/StructuredDdbBackend";
import { FullTextDdbBackend } from "../DynamoDBDataItemDBDriver/Indexing/FullTextDdbBackend";
import { StructuredS3Backend } from "../S3FileItemDBDriver/Indexing/StructuredS3Backend";
import { FullTextS3Backend } from "../S3FileItemDBDriver/Indexing/FullTextS3Backend";
import { FullTextMemoryBackend } from "../InMemoryDataItemDBDriver/Indexing/FullTextMemoryBackend";
import { qualifyIndexField } from "../../../Indexing/fieldQualification";
import { createEndpointAuthorityFixture } from "./EndpointAuthority.test-utils";
import { TypeInfoORMService } from "../../TypeInfoORMService";
import { getTypeInfoORMIndexingConfigFromTypeInfoMap } from "../../getTypeInfoORMIndexingConfigFromTypeInfoMap";
import {
  ComparisonOperators as Op,
  type SearchCriteria,
  type ListItemsConfig,
} from "../../../../common/SearchTypes";
import { encodeRelationEntityId } from "../../../Indexing/rel/entityIdentity";
import { canonicalRelationName } from "../../../Indexing/rel/relationIdentity";
import {
  validateSearchCriteria,
  validateLocalSearchCriteria,
} from "../../../../common/SearchValidation";

const kinds = ["memory", "dynamo", "s3", "canonical"] as const;
const eq = (fieldName: string, value: string | number): SearchCriteria => ({
  fieldName,
  operator: Op.EQUALS,
  value,
});
const related = (
  fromTypeName: string,
  fieldName: string,
  direction: "in" | "out",
  operand?: string | number | SearchCriteria,
): SearchCriteria => ({
  related: {
    fromTypeName,
    fieldName,
    direction,
    ...(typeof operand === "object"
      ? { criteria: operand }
      : operand === undefined
        ? {}
        : { item: operand }),
  },
});
const relation = (
  from: string,
  field: string,
  to: string,
  type = "Contact",
) => ({
  fromTypeName: type,
  fromTypeFieldName: field,
  fromTypePrimaryFieldValue: from,
  toTypePrimaryFieldValue: to,
});
const make = async (kind: (typeof kinds)[number]) => {
  const f = createEndpointAuthorityFixture(kind);
  const structured =
    kind === "dynamo"
      ? new StructuredDdbBackend({
          client: f.client,
          table: { tableName: "Endpoint" },
        })
      : kind === "s3"
        ? new StructuredS3Backend({ store: f.store })
        : undefined;
  const text =
    kind === "dynamo"
      ? new FullTextDdbBackend({
          client: f.client,
          table: { tableName: "Endpoint" },
        })
      : kind === "s3"
        ? new FullTextS3Backend({ store: f.store })
        : new FullTextMemoryBackend();
  for (const type of ["Contact", "Car"]) {
    f.map[type].fields!.code = {
      type: "string",
      array: false,
      readonly: false,
      optional: true,
      tags: { indexed: { exact: true } },
    };
    f.map[type].fields!.rank = {
      type: "number",
      array: false,
      readonly: false,
      optional: false,
      tags: { indexed: { range: true, exact: true } },
    };
  }
  f.map.Contact.fields!.note = {
    tags: { indexed: { text: true } },
    type: "string",
    array: false,
    readonly: false,
    optional: true,
  };
  f.config.indexing = getTypeInfoORMIndexingConfigFromTypeInfoMap(f.map, {
    ...f.config.indexing,
    backend: {
      ...f.config.indexing.backend,
      text: new FullTextMemoryBackend(),
    },
    allowFullScanFallback: true,
  });
  const orm = () => new TypeInfoORMService(f.config);
  for (const [id, code, rank, note] of [
    ["a", "red", 1, "bright red fox"],
    ["b", "blue", 2, "bright fox red"],
    ["c", "red", 3, "green fox"],
    ["same", "none", 4, ""],
  ] as const)
    await orm().create("Contact", { id, code, rank, note });
  for (const [id, code, rank] of [
    ["x", "red", 4],
    ["y", "blue", 1],
    ["z", "red", 3],
    ["same", "none", 2],
    ["w", "missing", 5],
  ] as const)
    await orm().create("Car", { id, code, rank });
  await orm().create("Contractor", { id: "a" });
  for (const [from, field, to] of [
    ["a", "cars", "x"],
    ["a", "cars", "z"],
    ["b", "cars", "y"],
    ["c", "cars", "z"],
    ["same", "cars", "same"],
    ["a", "manager", "b"],
    ["b", "manager", "c"],
    ["a", "mentors", "c"],
  ])
    await orm().createRelationship(relation(from, field, to));
  await orm().createRelationship(relation("a", "cars", "w", "Contractor"));
  return { ...f, orm };
};
const ids = (items: Array<Record<string, any>>) => items.map((i) => i.id);
const pages = async (
  f: Awaited<ReturnType<typeof make>>,
  type: string,
  config: ListItemsConfig,
) => {
  const output = [],
    cursors = [];
  let cursor: string | undefined;
  do {
    const page = await f
      .orm()
      .list(type, { ...config, itemsPerPage: 1, cursor }, ["id"]);
    output.push(...ids(page.items));
    if (page.cursor) cursors.push(page.cursor);
    if (page.cursor === cursor && cursor) throw new Error("No query progress");
    cursor = page.cursor;
  } while (cursor);
  return { output, cursors };
};
/** Independent direct, inverse, recursive and mixed Boolean sets with exact native ordering. */
export const runCrossTypeRelationshipCriteria = async () => {
  const results = [];
  for (const kind of kinds) {
    const f = await make(kind);
    const direct = await pages(f, "Car", {
      criteria: related("Contact", "cars", "in", "a"),
      sortFields: [{ field: "rank" }],
    });
    const inverse = await pages(f, "Contact", {
      criteria: related("Contact", "cars", "out", "z"),
      sortFields: [{ field: "rank", reverse: true }],
    });
    const nested = await pages(f, "Car", {
      criteria: related(
        "Contact",
        "cars",
        "in",
        related("Contact", "manager", "out", eq("code", "red")),
      ),
      sortFields: [{ field: "rank" }],
    });
    const mixed = await pages(f, "Car", {
      criteria: {
        and: [
          {
            or: [
              related("Contact", "cars", "in", "a"),
              related("Contact", "cars", "in", "b"),
            ],
          },
          { not: eq("id", "x") },
        ],
      },
      sortFields: [{ field: "rank" }],
    });
    const negative = await pages(f, "Car", {
      criteria: { not: related("Contact", "cars", "in", "a") },
      sortFields: [{ field: "rank" }],
    });
    const phrase = await pages(f, "Car", {
      criteria: related("Contact", "cars", "in", {
        fieldName: "note",
        operator: Op.TEXT_PHRASE,
        value: "red fox",
      }),
      sortFields: [{ field: "rank" }],
    });
    const convenience = await f.orm().listRelatedItems(
      {
        relationshipItemOrigin: {
          fromTypeName: "Contact",
          fromTypeFieldName: "cars",
          fromTypePrimaryFieldValue: "a",
        },
        criteria: eq("code", "red"),
        sortFields: [{ field: "rank" }],
        itemsPerPage: 2,
      },
      ["id"],
    );
    results.push({
      direct: direct.output,
      inverse: inverse.output,
      nested: nested.output,
      mixed: mixed.output,
      negative: negative.output,
      phrase: phrase.output,
      convenience: ids(convenience.items),
    });
  }
  return {
    memory: results[0],
    dynamoEqual: JSON.stringify(results[0]) === JSON.stringify(results[1]),
    s3Equal: JSON.stringify(results[0]) === JSON.stringify(results[2]),
    canonicalEqual: JSON.stringify(results[0]) === JSON.stringify(results[3]),
  };
};
/** Explicit compatible-field subqueries preserve projection scope, deduplication and recursion. */
export const runCrossTypeMembershipSubquery = async () => {
  const output: Array<{
    matched: any[];
    duplicateProjection: any[];
    empty: any[];
    negative: any[];
  }> = [];
  for (const kind of kinds) {
    const f = await make(kind);
    const query: SearchCriteria = {
      inQuery: {
        fieldName: "code",
        query: {
          typeName: "Contact",
          select: "code",
          criteria: related("Contact", "manager", "out", "c"),
        },
      },
    };
    const matched = await pages(f, "Car", {
      criteria: query,
      sortFields: [{ field: "rank" }],
    });
    const all = await pages(f, "Car", {
      criteria: {
        inQuery: {
          fieldName: "code",
          query: {
            typeName: "Contact",
            select: "code",
            criteria: eq("code", "red"),
          },
        },
      },
      sortFields: [{ field: "rank" }],
    });
    const empty = await pages(f, "Car", {
      criteria: {
        inQuery: {
          fieldName: "code",
          query: {
            typeName: "Contact",
            select: "code",
            criteria: eq("code", "absent"),
          },
        },
      },
    });
    const negative = await pages(f, "Car", {
      criteria: { not: query },
      sortFields: [{ field: "rank" }],
    });
    output.push({
      matched: matched.output,
      duplicateProjection: all.output,
      empty: empty.output,
      negative: negative.output,
    });
  }
  return {
    memory: output[0],
    parity: output.every(
      (r) => JSON.stringify(r) === JSON.stringify(output[0]),
    ),
  };
};
const rejected = async (action: () => Promise<unknown>) => {
  try {
    await action();
    return false;
  } catch {
    return true;
  }
};
/** Forbidden nested operands fail before any physical driver/index access, regardless of Boolean shape. */
export const runCrossTypeRestrictions = async () => {
  const f = await make("memory");
  const criteria = [
    related("Contact", "cars", "in", eq("note", "private")),
    { not: related("Contact", "cars", "in", eq("note", "private")) },
    {
      or: [
        eq("id", "x"),
        related("Contact", "cars", "in", eq("note", "private")),
      ],
    },
  ] as SearchCriteria[];
  f.map.Contact.fields!.note.tags = { deniedOperations: { READ: true } };
  let io = 0;
  for (const driver of Object.values(f.drivers))
    for (const method of [
      "readItem",
      "readItems",
      "listItems",
      "listItemsByIdentity",
      "readItemStronglyConsistent",
    ] as const)
      (driver as any)[method] = async () => {
        io++;
        throw new Error("forbidden IO");
      };
  f.values.terms.query = async () => {
    io++;
    throw new Error("forbidden IO");
  };
  f.backend.getIncoming = async () => {
    io++;
    throw new Error("forbidden IO");
  };
  const forbidden = await Promise.all(
    criteria.map((criteria) =>
      rejected(() => f.orm().list("Car", { criteria })),
    ),
  );
  const projection = await rejected(() =>
    f.orm().list("Car", {
      criteria: {
        inQuery: {
          fieldName: "code",
          query: { typeName: "Contact", select: "note" },
        },
      },
    }),
  );
  const incompatible = await rejected(() =>
    f.orm().list("Car", {
      criteria: {
        inQuery: {
          fieldName: "rank",
          query: { typeName: "Contact", select: "code" },
        },
      },
    }),
  );
  const wrongDirection = await rejected(() =>
    f.orm().list("Car", { criteria: related("Contact", "cars", "out", "a") }),
  );
  const unknown = await rejected(() =>
    f.orm().list("Car", { criteria: related("Unknown", "cars", "in", "a") }),
  );
  f.map.Contact.fields!.id.tags = { deniedOperations: { READ: true } };
  const hiddenIdentity = await rejected(() =>
    f.orm().list("Car", { criteria: related("Contact", "cars", "in", "a") }),
  );
  f.map.Contact.fields!.id.tags = {};
  f.map.Contact.fields!.cars.tags = { deniedOperations: { READ: true } };
  const hiddenRelation = await rejected(() =>
    f.orm().list("Car", {
      criteria: { not: related("Contact", "cars", "in", "a") },
    }),
  );
  f.map.Contact.fields!.cars.tags = {};
  f.map.Contact.tags = { deniedOperations: { READ: true } };
  const hiddenType = await rejected(() =>
    f.orm().list("Car", {
      criteria: {
        inQuery: {
          fieldName: "code",
          query: { typeName: "Contact", select: "code" },
        },
      },
    }),
  );
  return {
    forbidden: forbidden.every(Boolean),
    projection,
    incompatible,
    wrongDirection,
    unknown,
    hiddenIdentity,
    hiddenRelation,
    hiddenType,
    noIO: io === 0,
  };
};
/** Typed namespaces, explicit bounded failure and position-only continuation survive deletion of the boundary. */
export const runCrossTypePositionsAndDeepCriteria = async () => {
  const result: Array<{
    first: any[];
    next: any[];
    isolated: any[];
    shape: boolean;
    wrong: boolean;
    deep: ReturnType<typeof ids>;
  }> = [];
  for (const kind of kinds) {
    const f = await make(kind);
    const criteria = related("Contact", "cars", "in", "a");
    const first = await f
      .orm()
      .list(
        "Car",
        { criteria, sortFields: [{ field: "rank" }], itemsPerPage: 1 },
        ["id"],
      );
    const envelope = JSON.parse(first.cursor!);
    const shape =
      Object.keys(envelope).sort().join() === "after,query,version" &&
      Object.keys(envelope.after).sort().join() === "id,order";
    const wrong = await rejected(() =>
      f.orm().list("Car", {
        criteria: related("Contractor", "cars", "in", "a"),
        sortFields: [{ field: "rank" }],
        itemsPerPage: 1,
        cursor: first.cursor,
      }),
    );
    await f.orm().delete("Car", "z");
    const next = await f.orm().list(
      "Car",
      {
        criteria,
        sortFields: [{ field: "rank" }],
        itemsPerPage: 1,
        cursor: first.cursor,
      },
      ["id"],
    );
    const isolated = await pages(f, "Car", {
      criteria: related("Contractor", "cars", "in", "a"),
    });
    let deep: SearchCriteria = eq("id", "a");
    for (let i = 0; i < 17; i++)
      deep = related("Contact", "manager", "out", deep);
    const deepPage = await f.orm().list("Contact", { criteria: deep });
    result.push({
      first: ids(first.items),
      next: ids(next.items),
      isolated: isolated.output,
      shape,
      wrong,
      deep: ids(deepPage.items),
    });
  }
  return {
    memory: result[0],
    parity: result.every(
      (r) => JSON.stringify(r) === JSON.stringify(result[0]),
    ),
  };
};

/** Known-origin membership seeks only its native partition, independent of unrelated collection/graph size. */
export const runCrossTypeNativeCost = async () => {
  const results = [];
  for (const kind of kinds) {
    const samples = [];
    for (const size of [0, 1000]) {
      const f = await make(kind);
      for (let i = 0; i < size; i++) {
        await f.orm().create("Car", { id: `unrelated-${i}`, rank: 100 + i });
        if (kind !== "canonical")
          await f.backend.putEdge({
            key: {
              from: encodeRelationEntityId("Contact", `unrelated-${i}`),
              to: encodeRelationEntityId("Car", `unrelated-${i}`),
              relation: canonicalRelationName("Contact", "cars"),
            },
          });
      }
      // The ordinary canonical collection scan is forbidden for both nested and top-level queries.
      for (const driver of Object.values(f.drivers))
        driver.listItems = async () => {
          throw new Error("Cross-type query scanned canonical items");
        };
      let canonicalRows = 0;
      const list = f.canonical.listItemsByIdentity;
      f.canonical.listItemsByIdentity = async (...args) => {
        const page = await list(...args);
        canonicalRows += page.items.length;
        return page;
      };
      f.reset();
      const result = await pages(f, "Car", {
        criteria: related("Contact", "cars", "in", "a"),
      });
      samples.push({
        ...f.metrics,
        canonicalRows,
        exact: result.output.join() === "x,z",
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

/** Missing endpoints, stale mirrors and authority mismatches cannot enter mixed or negated membership sets. */
export const runCrossTypeDamagedEvidence = async () => {
  const results: Array<{
    positive: any[];
    negative: any[];
    nested: any[];
    noRevival: any[];
  }> = [];
  for (const kind of kinds) {
    const f = await make(kind);
    await f.drivers.Contact.deleteItem("a"); // External delete leaves relationship evidence behind.
    const query = related("Contact", "cars", "in", "a");
    const positive = await pages(f, "Car", { criteria: query });
    const negative = await pages(f, "Car", { criteria: { not: query } });
    const nested = await pages(f, "Car", {
      criteria: related("Contact", "cars", "in", eq("code", "red")),
    });
    await f.drainHealth();
    const noRevival = await pages(f, "Car", { criteria: query });
    results.push({
      positive: positive.output,
      negative: negative.output,
      nested: nested.output,
      noRevival: noRevival.output,
    });
  }
  return {
    memory: results[0],
    parity: results.every(
      (r) => JSON.stringify(r) === JSON.stringify(results[0]),
    ),
  };
};

/** Cycles and malformed nested expressions cannot be hidden under Boolean branches. */
export const runCrossTypeShapeValidation = () => {
  const invalid: unknown[] = [
    {
      related: {
        fromTypeName: "Contact",
        fieldName: "cars",
        direction: "both",
      },
    },
    {
      related: {
        fromTypeName: "Contact",
        fieldName: "cars",
        direction: "out",
        item: 0,
        criteria: eq("id", "x"),
      },
    },
    {
      related: {
        fromTypeName: "Contact",
        fieldName: "cars",
        direction: "in",
        item: false,
      },
    },
    {
      inQuery: {
        fieldName: "code",
        query: { typeName: "Contact", select: "code", domain: [] },
      },
    },
    {
      or: [
        eq("id", "x"),
        {
          inQuery: {
            fieldName: "code",
            query: {
              typeName: "Contact",
              select: "code",
              criteria: { and: [] },
            },
          },
        },
      ],
    },
  ];
  const rejected = invalid.every((node) => {
    try {
      validateSearchCriteria(node as SearchCriteria);
      return false;
    } catch {
      return true;
    }
  });
  const cyclic: SearchCriteria = { not: eq("id", "a") };
  cyclic.not = cyclic;
  let cyclesRejected = false;
  try {
    validateSearchCriteria(cyclic);
  } catch (error: any) {
    cyclesRejected = error.message === "INVALID_SEARCH_CRITERIA";
  }
  let localOnly = false;
  try {
    validateLocalSearchCriteria({
      or: [eq("id", "x"), related("Contact", "cars", "in", "a")],
    });
  } catch {
    localOnly = true;
  }
  let optionalOperands = true;
  try {
    validateSearchCriteria({
      related: {
        fromTypeName: "Contact",
        fieldName: "cars",
        direction: "in",
        item: "a",
        criteria: undefined,
      },
    });
    validateSearchCriteria({
      inQuery: {
        fieldName: "code",
        query: { typeName: "Contact", select: "code", criteria: undefined },
      },
    });
  } catch {
    optionalOperands = false;
  }
  return { rejected, cyclesRejected, localOnly, optionalOperands };
};

/** Explicit primary projections, zero/numeric identities and qualified definitions keep their distinct typed scopes. */
export const runCrossTypeTypedIdentity = async () => {
  const output: Array<{
    numeric: any[];
    owners: any[];
    projected: any[];
    qualified: any[];
    self: any[];
    corruptRootExcluded: boolean;
    corruptProjectionExcluded: boolean;
  }> = [];
  for (const kind of kinds) {
    const f = await make(kind);
    await f.orm().create("Numeric", { id: 0 });
    await f.orm().create("Car", { id: "numeric-zero", rank: 0 });
    await f.orm().create("Qualified.Type/é", { id: "q/é" });
    await f.orm().createRelationship({
      ...relation("a", "numeric", "unused"),
      toTypePrimaryFieldValue: 0,
    });
    await f
      .orm()
      .createRelationship(
        relation("q/é", "field.name#", "a", "Qualified.Type/é"),
      );
    await f.orm().createRelationship(relation("same", "manager", "same"));
    const numeric = await pages(f, "Numeric", {
      criteria: related("Contact", "numeric", "in", "a"),
    });
    const owners = await pages(f, "Contact", {
      criteria: related("Contact", "numeric", "out", 0),
    });
    const projected = await pages(f, "Car", {
      criteria: {
        inQuery: {
          fieldName: "rank",
          query: { typeName: "Numeric", select: "id", criteria: eq("id", 0) },
        },
      },
    });
    const qualified = await pages(f, "Contact", {
      criteria: related("Qualified.Type/é", "field.name#", "in", "q/é"),
    });
    const self = await pages(f, "Contact", {
      criteria: related("Contact", "manager", "out", "same"),
    });
    // Corrupt storage/index evidence may carry a primary scalar of the wrong
    // declared type; it must not become a root or projected membership witness.
    await f.drivers.Numeric.updateItem("0", { id: "0", code: "red" });
    f.map.Numeric.fields!.code = {
      type: "string",
      array: false,
      readonly: false,
      optional: true,
    };
    f.config.indexing.fieldsByType!.Numeric ??= {};
    f.config.indexing.fieldsByType!.Numeric.code = { exact: true };
    const terms = f.config.indexing.backend.values.terms;
    const queryTerms = terms.query.bind(terms);
    terms.query = async (field, mode, value, options) => {
      if (field === qualifyIndexField("Numeric", "code") && value === "red")
        return { candidateIds: ["0"] };
      const page = await queryTerms(field, mode, value, options);
      return field === typeIdentityField("Numeric")
        ? { ...page, candidateIds: [...page.candidateIds, "0"] }
        : page;
    };
    const corruptRoot = await f
      .orm()
      .list("Numeric", { criteria: { not: eq("id", 999) } }, ["id"]);
    const corruptProjection = await f.orm().list("Car", {
      criteria: {
        inQuery: {
          fieldName: "code",
          query: { typeName: "Numeric", select: "code" },
        },
      },
    });
    terms.query = queryTerms;
    output.push({
      numeric: numeric.output,
      owners: owners.output,
      projected: projected.output,
      qualified: qualified.output,
      self: self.output,
      corruptRootExcluded:
        ids(corruptRoot.items).join() === "0" &&
        typeof corruptRoot.items[0]?.id === "number",
      corruptProjectionExcluded: corruptProjection.items.length === 0,
    });
  }
  return {
    memory: output[0],
    parity: output.every(
      (r) => JSON.stringify(r) === JSON.stringify(output[0]),
    ),
  };
};

/** Native approximate postings are only candidates; nested canonical verification rejects false membership. */
export const runCrossTypeTextVerification = async () => {
  const results = [];
  for (const kind of kinds) {
    const f = await make(kind);
    // Deliberately make b's text index claim a phrase absent from its canonical item.
    await f.config.indexing.backend.text!.writeDocument!(
      { id: "b", note: "bright red fox" },
      "id",
      "note",
      qualifyIndexField("Contact", "note"),
    );
    const phrase: SearchCriteria = {
      fieldName: "note",
      operator: Op.TEXT_PHRASE,
      value: "red fox",
    };
    const positive = await pages(f, "Car", {
      criteria: related("Contact", "cars", "in", phrase),
      sortFields: [{ field: "rank" }],
    });
    const negative = await pages(f, "Car", {
      criteria: { not: related("Contact", "cars", "in", phrase) },
      sortFields: [{ field: "rank" }],
    });
    results.push(
      positive.output.join() === "z,x" && negative.output.join() === "y,same,w",
    );
  }
  return {
    memory: results[0],
    dynamo: results[1],
    s3: results[2],
    canonical: results[3],
  };
};

/** More than 1,000 members with tied sorts use bounded native root streams and emitted-only fresh-instance resume. */
export const runCrossTypeLargeDomain = async () => {
  const results = [];
  for (const kind of kinds) {
    const f = await make(kind);
    const expected = [
      { id: "x", rank: 4 },
      { id: "z", rank: 3 },
    ];
    for (let i = 0; i < 1005; i++) {
      const id = `member.${String(i).padStart(4, "0")}`,
        rank = 100 + Math.floor(i / 2);
      await f.orm().create("Car", { id, rank, code: "red" });
      await f.orm().createRelationship(relation("a", "cars", id));
      expected.push({ id, rank });
    }
    const query = related("Contact", "cars", "in", eq("code", "red"));
    const collected: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await f.orm().list(
        "Car",
        {
          criteria: query,
          sortFields: [{ field: "rank", reverse: true }],
          itemsPerPage: 137,
          cursor,
        },
        ["id"],
      );
      collected.push(...page.items.map((i) => String(i.id)));
      cursor = page.cursor;
    } while (cursor);
    expected.sort(
      (a, b) => b.rank - a.rank || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
    );
    const byIdentity: string[] = [];
    cursor = undefined;
    do {
      const page = await f
        .orm()
        .list("Car", { criteria: query, itemsPerPage: 137, cursor }, ["id"]);
      byIdentity.push(...page.items.map((i) => String(i.id)));
      cursor = page.cursor;
    } while (cursor);
    if (
      collected.join() !== expected.map((i) => i.id).join() ||
      byIdentity.join() !==
        expected
          .map((i) => i.id)
          .sort()
          .join()
    )
      throw new Error(
        JSON.stringify({
          kind,
          count: collected.length,
          identityCount: byIdentity.length,
          first: collected.slice(0, 4),
          last: collected.slice(-4),
          identityFirst: byIdentity.slice(0, 4),
          identityLast: byIdentity.slice(-4),
          mismatch: collected.findIndex((id, i) => id !== expected[i]?.id),
        }),
      );
    results.push(new Set(collected).size === 1007);
  }
  return {
    memory: results[0],
    dynamo: results[1],
    s3: results[2],
    canonical: results[3],
  };
};

/** Known-opposite membership hydrates one bounded batch of exact authority slots rather than independent edge loops. */
export const runCrossTypeBatchMembership = async () => {
  const results = [];
  for (const kind of ["memory", "dynamo", "s3"] as const) {
    const f = await make(kind),
      sizes: number[] = [];
    const hasEdges = f.backend.hasEdges.bind(f.backend);
    f.backend.hasEdges = async (keys, options) => {
      sizes.push(keys.length);
      return hasEdges(keys, options);
    };
    const result = await f.orm().list("Car", {
      criteria: related("Contact", "cars", "in", "a"),
      itemsPerPage: 4,
    });
    results.push(
      ids(result.items).join() === "x,z" &&
        sizes.includes(2) &&
        sizes.every((size) => size <= 4),
    );
  }
  return { memory: results[0], dynamo: results[1], s3: results[2] };
};

/** Shared full native index/relationship fixture for focused review regressions. */
export { make as createCrossTypeFixture };

/** An unfinished source sample must keep sparse native relationship and term candidates viable. */
export const runOrderedSparseDomainCost = async () => {
  const results = [];
  for (const kind of ["memory", "canonical"] as const) {
    const f = await make(kind);
    const orm = f.orm();
    await orm.create("Contact", { id: "selected-owner", rank: 0 });
    for (let index = 0; index < 1_500; index++)
      await orm.create("Car", {
        id: `unrelated-${index}`,
        rank: 100 + index,
        code: "dense",
      });
    for (let index = 0; index < 100; index++) {
      const id = `selected-${String(index).padStart(3, "0")}`;
      await orm.create("Car", { id, rank: 2_000 + index, code: "sparse" });
      await orm.createRelationship(relation("selected-owner", "cars", id));
    }
    // Exercise the planner when the provider can seek by rank but has no occupancy pruning.
    f.config.indexing.backend.values.occupancy = undefined;
    let orderedRows = 0;
    const { ranges, terms } = f.config.indexing.backend.values;
    const read = ranges.all.bind(ranges);
    ranges.all = async (field, options) => {
      const page = await read(field, options);
      if (field === qualifyIndexField("Car", "rank"))
        orderedRows += page.candidateIds.length;
      return page;
    };
    let denseRows = 0;
    const readTerm = terms.query.bind(terms);
    terms.query = async (field, mode, value, options) => {
      const page = await readTerm(field, mode, value, options);
      if (field === qualifyIndexField("Car", "code") && value === "dense")
        denseRows += page.candidateIds.length;
      return page;
    };
    const strategies: string[] = [];
    f.config.indexing.observability = {
      onListRoutingDecision: ({ plan }) => {
        if (plan) strategies.push(plan.executionStrategy);
      },
    };
    const sortFields = [{ field: "rank" }];
    const scan = async (criteria: SearchCriteria, sort = sortFields) => {
      const query = { criteria, sortFields: sort, itemsPerPage: 4 };
      const first = await orm.list("Car", query, ["id"]);
      const next = await orm.list("Car", { ...query, cursor: first.cursor }, [
        "id",
      ]);
      return [...first.items, ...next.items].map((item) => item.id);
    };
    const expected = Array.from(
      { length: 8 },
      (_, index) => `selected-00${index}`,
    ).join();
    const relationship = related("Contact", "cars", "in", "selected-owner");
    const relatedIds = await scan(relationship);
    const termIds = await scan(eq("code", "sparse"));
    const compoundIds = await scan(relationship, [
      ...sortFields,
      { field: "code" },
    ]);
    const smallOrderedWork = orderedRows > 0 && orderedRows < 300;
    const expectedStrategies = [
      "boundedExact",
      "orderedIndexFirst", // Relationship page, then cheap seek from its cursor.
      "boundedExact",
      "orderedIndexFirst", // Term page, then cheap seek from its cursor.
      "boundedExact",
      "boundedExact", // Compound ordering has no native source.
    ];
    const selectivity = strategies.join() === expectedStrategies.join();
    strategies.length = 0;
    const denseIds = await scan(eq("code", "dense"));
    results.push({
      related: relatedIds.join() === expected,
      term: termIds.join() === expected,
      compound: compoundIds.join() === expected,
      smallOrderedWork,
      selectivity,
      dense:
        denseIds.join() ===
        Array.from({ length: 8 }, (_, index) => `unrelated-${index}`).join(),
      orderedWon:
        denseRows < 200 &&
        strategies.length === 2 &&
        strategies.every((strategy) => strategy === "orderedIndexFirst"),
    });
  }
  return { indexed: results[0], canonical: results[1] };
};
