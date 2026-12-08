import {
  ComparisonOperators as Op,
  type SearchCriteria,
} from "../../common/SearchTypes";
import {
  type TypeInfoMap,
  type TypeInfoDataItem,
} from "../../common/TypeParsing/TypeInfo";
import { validateSearchCriteria } from "../../common/SearchValidation";
import { doesTypeInfoDataItemMatchSearchCriteria as matches } from "../../common/SearchUtils";
import {
  DACConstraintType as Rule,
  type DACRole,
  WILDCARD_SIGNIFIER_PROTOTYPE as wildcard,
} from "../DataAccessControl";
import { OperationGroup } from "../../common/TypeInfoORM";
import { TypeInfoORMService } from "./TypeInfoORMService";
import { InMemoryDataItemDBDriver } from "./drivers/InMemoryDataItemDBDriver";
import { ItemRelationshipInfoIdentifyingKeys } from "../../common/ItemRelationshipInfoTypes";
import { InMemoryItemRelationshipDBDriver } from "./drivers/InMemoryItemRelationshipDBDriver";
import { StructuredInMemoryBackend } from "./drivers/InMemoryDataItemDBDriver/Indexing/StructuredInMemoryBackend";
import { FullTextMemoryBackend } from "./drivers/InMemoryDataItemDBDriver/Indexing/FullTextMemoryBackend";
import { qualifyIndexField } from "../Indexing/fieldQualification";
import { criteriaToIndexExpression } from "./indexing/criteriaToIndexExpression";
import { searchIndex } from "../Indexing/query";
import { getTypeInfoORMIndexingConfigFromTypeInfoMap } from "./getTypeInfoORMIndexingConfigFromTypeInfoMap";

const field = (type: "string" | "number", array = false) => ({
  type,
  array,
  readonly: false,
  optional: true,
});
const equal = (fieldName: string, value: string | number): SearchCriteria => ({
  fieldName,
  operator: Op.EQUALS,
  value,
});
const context = { accessingRoleId: "reader" };
const errorOf = async (fn: () => unknown) => {
  try {
    await fn();
    return false;
  } catch {
    return true;
  }
};

export const runRecursiveCommonSemantics = () => {
  const item = {
    id: "1",
    tags: ["red", "blue"],
    score: 5,
    title: "Distributed runtime",
  };
  const expression: SearchCriteria = {
    and: [
      { or: [equal("score", 5), equal("score", 9)] },
      {
        not: {
          or: [
            equal("tags", "green"),
            { not: equal("title", "Distributed runtime") },
          ],
        },
      },
    ],
  };
  const rejected = [
    { and: [] },
    { or: [] },
    { not: null },
    { and: [equal("score", 5)], or: [equal("score", 9)] },
    { fieldName: "score", operator: "NOPE", value: 5 },
    { fieldName: "score", operator: Op.BETWEEN, valueOptions: [5] },
    { fieldName: "score", operator: Op.IN, valueOptions: [] },
    { fieldName: "score", operator: Op.EXISTS, value: 5 },
    { fieldName: "score", customOperator: "backend", value: 5 },
    { fieldName: "score", operator: Op.GREATER_THAN, value: null },
  ].every((node) => {
    try {
      validateSearchCriteria(node as SearchCriteria);
      return false;
    } catch {
      return true;
    }
  });
  let deep: SearchCriteria = equal("score", 5);
  for (let i = 0; i < 16; i++) deep = { not: deep };
  let depthRejected = false;
  try {
    validateSearchCriteria(deep);
  } catch {
    depthRejected = true;
  }
  return {
    nested: matches(expression, item),
    rejected,
    depthRejected,
    nullExists: matches(
      { fieldName: "missing", operator: Op.NOT_EXISTS },
      { missing: null },
    ),
    missingNegation: matches({ not: equal("missing", "x") }, item),
    arrayMembership: matches(
      { fieldName: "tags", operator: Op.IN, valueOptions: ["blue"] },
      item,
    ),
    negativeArray: !matches(
      { fieldName: "tags", operator: Op.NOT_IN, valueOptions: ["red"] },
      item,
    ),
    emptyArray: matches(
      { fieldName: "tags", operator: Op.IS_EMPTY },
      { tags: [] },
    ),
  };
};

export const runRecursiveORMAccess = async (
  indexed: boolean,
  owned = false,
) => {
  const map: TypeInfoMap = {
    Record: {
      primaryField: "id",
      fields: {
        id: field("string"),
        secret: { ...field("string"), tags: { indexed: { exact: true } } },
        title: { ...field("string"), tags: { indexed: { text: true } } },
        tags: field("string", true),
        score: {
          ...field("number"),
          tags: { indexed: { exact: true, range: true } },
        },
        relation: { ...field("string"), typeReference: "Record" },
      },
    },
  };
  let next = 0;
  const driver = new InMemoryDataItemDBDriver<TypeInfoDataItem, "id">({
    tableName: "records",
    uniquelyIdentifyingFieldName: "id",
    generateUniqueIdentifier: () => String(++next),
  });
  const values = new StructuredInMemoryBackend();
  const relationships = new InMemoryItemRelationshipDBDriver({
    tableName: "relationships",
    uniquelyIdentifyingFieldName: ItemRelationshipInfoIdentifyingKeys.id,
  });
  const prefix = owned ? ["orm", "owner"] : ["orm"];
  const child: DACRole = {
    id: "child",
    constraints: [
      {
        type: Rule.ALLOW,
        pathIsPrefix: true,
        resourcePath: [...prefix, OperationGroup.ALL_ITEM_OPERATIONS, "Record"],
      },
      {
        type: Rule.DENY,
        pathIsPrefix: true,
        resourcePath: [...prefix, "READ", "Record", "2", "secret"],
      },
      {
        type: Rule.DENY,
        pathIsPrefix: true,
        resourcePath: [...prefix, "READ", "Record", "3"],
      },
      {
        type: Rule.DENY,
        resourcePath: [...prefix, "READ", "Record", wildcard, "tags", "hidden"],
      },
    ],
  };
  const roles: Record<string, DACRole> = {
    reader: { id: "reader", constraints: [], childRoleIds: ["child"] },
    child,
  };
  const indexing = indexed
    ? getTypeInfoORMIndexingConfigFromTypeInfoMap(map, {
        backend: {
          values,
          valueWriter: values,
          text: new FullTextMemoryBackend(),
        },
      })
    : undefined;
  const writer = new TypeInfoORMService({
    typeInfoMap: map,
    getDriver: () => driver,
    getRelationshipDriver: () => relationships,
    useDAC: false,
    indexing,
  });
  for (const item of [
    { title: "distributed runtime", secret: "no", score: 1, tags: ["safe"] },
    {
      title: "distributed x runtime",
      secret: "yes",
      score: 2,
      tags: ["hidden"],
    },
    { title: "hidden runtime", secret: "yes", score: 3, tags: ["safe"] },
    { title: "queue guide", secret: "no", score: 4, tags: ["safe"] },
  ])
    await writer.create("Record", item);
  const orm = new TypeInfoORMService({
    typeInfoMap: map,
    getDriver: () => driver,
    getRelationshipDriver: () => relationships,
    useDAC: true,
    indexing,
    dacConfig: {
      itemResourcePathPrefix: ["orm"],
      relationshipResourcePathPrefix: ["relationships"],
      getDACRoleById: async (id) => roles[id],
      ...(owned ? { getOwnerPrefix: async () => ["owner"] } : {}),
    },
  });
  const ids = async (criteria: SearchCriteria, sort = false) =>
    (
      await orm.list(
        "Record",
        {
          criteria,
          itemsPerPage: 10,
          ...(sort ? { sortFields: [{ field: "score" }] } : {}),
        },
        ["id"],
        context,
      )
    ).items.map((item) => item.id);
  if (indexed)
    await values.write(
      "1",
      {
        [qualifyIndexField("Record", "score")]: 99,
        [qualifyIndexField("Record", "secret")]: "no",
      },
      { typeName: "Record" },
    );
  let staleOrderRejected = !indexed;
  if (indexed) {
    try {
      await ids({ not: equal("secret", "yes") }, true);
    } catch (error: any) {
      staleOrderRejected = error.code === "INDEX_QUERY_STALE_ORDER";
    }
    await writer.reindexStoredItem("Record", "1");
  }
  const sortedNot = await ids({ not: equal("secret", "yes") }, true);
  const ordinary = await ids(equal("secret", "yes"));
  const missingRoleRejected = await errorOf(() =>
    orm.list("Record", {}, ["id"]),
  );
  const not = await ids({ not: equal("secret", "yes") });
  const doubleNot = await ids({ not: { not: equal("secret", "no") } });
  const or = await ids({
    or: [equal("score", 2), { not: equal("secret", "yes") }],
  });
  const array = await ids({
    not: { fieldName: "tags", operator: Op.CONTAINS, value: "safe" },
  });
  const first = await orm.list(
    "Record",
    { criteria: { not: equal("secret", "yes") }, itemsPerPage: 1 },
    ["id"],
    context,
  );
  const second = await orm.list(
    "Record",
    {
      criteria: { not: equal("secret", "yes") },
      itemsPerPage: 1,
      cursor: first.cursor,
    },
    ["id"],
    context,
  );
  const textNot = await ids({
    not: {
      fieldName: "title",
      operator: Op.TEXT_PHRASE,
      value: "distributed runtime",
    },
  });
  const malformedRejected = await errorOf(() =>
    orm.list(
      "Record",
      {
        criteria: {
          not: { fieldName: "relation", operator: Op.EQUALS, value: "x" },
        },
      },
      ["id"],
      context,
    ),
  );
  const unknownProjectionRejected = await errorOf(() =>
    orm.list("Record", {}, ["unknown"], context),
  );
  roles.reader = {
    id: "reader",
    constraints: [
      { type: Rule.ALLOW, resourcePath: [...prefix, "READ", "Record", "1"] },
      {
        type: Rule.ALLOW,
        resourcePath: [...prefix, "READ", "Record", "1", "id", "1"],
      },
      {
        type: Rule.ALLOW,
        resourcePath: [...prefix, "READ", "Record", "1", "tags", "safe"],
      },
      {
        type: Rule.ALLOW,
        resourcePath: [
          ...prefix,
          OperationGroup.ALL_ITEM_OPERATIONS,
          "Record",
          "1",
          "tags",
          "extra",
        ],
      },
    ],
  };
  await driver.updateItem("1", { tags: ["safe", "extra"] });
  const mixedGroupArrayGrants =
    (
      await orm.list(
        "Record",
        {
          criteria: {
            not: { fieldName: "tags", operator: Op.CONTAINS, value: "hidden" },
          },
        },
        ["id"],
        context,
      )
    ).items.length === 1;
  const malformedFalsyRejected = await errorOf(() =>
    orm.list(
      "Record",
      { criteria: null as unknown as SearchCriteria },
      ["id"],
      context,
    ),
  );
  roles.reader = {
    id: "reader",
    constraints: [
      { type: Rule.ALLOW, resourcePath: [...prefix, "READ", "Record", "1"] },
    ],
  };
  const unknownFieldExcluded =
    (await ids({ not: equal("secret", "yes") })).length === 0;
  const staticRole: DACRole = {
    id: "static",
    constraints: [
      ...child.constraints,
      {
        type: Rule.DENY,
        pathIsPrefix: true,
        resourcePath: [...prefix, "READ", "Record", wildcard, "secret"],
      },
    ],
  };
  roles.reader = staticRole;
  const staticFieldRejected = await errorOf(() =>
    orm.list(
      "Record",
      { criteria: { not: equal("secret", "no") } },
      ["id"],
      context,
    ),
  );
  const staticProjectionRejected = await errorOf(() =>
    orm.list("Record", {}, ["id", "secret"], context),
  );
  const staticSortRejected = await errorOf(() =>
    orm.list("Record", { sortFields: [{ field: "secret" }] }, ["id"], context),
  );
  map.Record.fields!.score.tags = {
    ...map.Record.fields!.score.tags,
    deniedOperations: { READ: true },
  };
  const typeInfoPredicateRejected = await errorOf(() =>
    orm.list(
      "Record",
      { criteria: { or: [equal("score", 1), equal("secret", "no")] } },
      ["id"],
      context,
    ),
  );
  const typeInfoSortRejected = await errorOf(() =>
    orm.list("Record", { sortFields: [{ field: "score" }] }, ["id"], context),
  );
  const typeInfoProjectionRejected = await errorOf(() =>
    orm.list("Record", {}, ["score"], context),
  );
  map.Record.tags = { deniedOperations: { READ: true } };
  const typeDenied = await errorOf(() =>
    orm.list("Record", {}, ["id"], context),
  );
  return {
    not,
    sortedNot,
    staleOrderRejected,
    ordinary,
    missingRoleRejected,
    doubleNot,
    or,
    array,
    pages: [first.items[0]?.id, second.items[0]?.id],
    terminal: !second.cursor,
    textNot,
    malformedRejected,
    unknownProjectionRejected,
    staticFieldRejected,
    unknownFieldExcluded,
    mixedGroupArrayGrants,
    malformedFalsyRejected,
    staticProjectionRejected,
    staticSortRejected,
    typeInfoPredicateRejected,
    typeInfoSortRejected,
    typeInfoProjectionRejected,
    typeDenied,
  };
};

export const runRecursiveBudgets = async (indexed: boolean) => {
  const typeInfoMap: TypeInfoMap = {
    NumberRecord: {
      primaryField: "id",
      fields: { id: field("string"), score: field("number") },
    },
  };
  let next = 0;
  const driver = new InMemoryDataItemDBDriver<TypeInfoDataItem, "id">({
    tableName: "numbers",
    uniquelyIdentifyingFieldName: "id",
    generateUniqueIdentifier: () => String(++next),
  });
  const values = new StructuredInMemoryBackend();
  const relationships = new InMemoryItemRelationshipDBDriver({
    tableName: "relations",
    uniquelyIdentifyingFieldName: ItemRelationshipInfoIdentifyingKeys.id,
  });
  const indexing = indexed
    ? { backend: { values, valueWriter: values }, limits: { maxCandidates: 2 } }
    : undefined;
  const orm = new TypeInfoORMService({
    typeInfoMap,
    getDriver: () => driver,
    getRelationshipDriver: () => relationships,
    useDAC: false,
    indexing,
  });
  for (const score of [1, 2]) await orm.create("NumberRecord", { score });
  const first = await orm.list("NumberRecord", {
    criteria: { not: equal("score", 2) },
  });
  // Lower scan budget explicitly: three canonical records must fail, even though
  // the complement has only two matches and would fit in a result page.
  await orm.create("NumberRecord", { score: 3 });
  const budgetOrm = indexed
    ? orm
    : new TypeInfoORMService({
        typeInfoMap,
        getDriver: () => driver,
        getRelationshipDriver: () => relationships,
        useDAC: false,
        indexing: {
          backend: { values },
          allowFullScanFallback: true,
          limits: { maxCandidates: 2 },
        },
      });
  let overflow = "none";
  try {
    await budgetOrm.list("NumberRecord", {
      criteria: indexed
        ? { not: equal("score", 2) }
        : { and: [{ not: equal("score", 2) }, equal("score", 1)] },
    });
  } catch (error: any) {
    overflow = error.code;
  }
  const canonicalWithoutUniverseRejected = await errorOf(() =>
    searchIndex(
      { values },
      { type: "canonical", criteria: { not: equal("score", 2) } },
    ),
  );
  const expression: SearchCriteria = {
    and: [
      equal("score", 1),
      { or: [equal("score", 2), { not: equal("score", 3) }] },
    ],
  };
  const compiled = criteriaToIndexExpression("NumberRecord", expression, {
    score: { exact: true },
  });
  const compilerPreservesNestedNot =
    JSON.stringify(compiled).includes('"canonical"') &&
    JSON.stringify(compiled).includes('"not"');
  const leafBudgetRejected = await errorOf(() =>
    validateSearchCriteria({
      and: Array.from({ length: 65 }, () => equal("score", 1)),
    }),
  );
  const branchBudgetRejected = await errorOf(() =>
    validateSearchCriteria({
      or: Array.from({ length: 33 }, () => equal("score", 1)),
    }),
  );
  const configuredDepthRejected = await errorOf(() =>
    validateSearchCriteria(
      { not: { not: equal("score", 1) } },
      { maxDepth: 2 },
    ),
  );
  const malformedDriverRejected = await errorOf(() =>
    driver.listItems({ criteria: null as unknown as SearchCriteria }),
  );
  const malformedCompilerRejected = await errorOf(() =>
    criteriaToIndexExpression(
      "NumberRecord",
      null as unknown as SearchCriteria,
      {},
    ),
  );
  return {
    malformedDriverRejected,
    malformedCompilerRejected,
    ids: first.items.map((item) => item.id),
    overflow,
    canonicalWithoutUniverseRejected,
    compilerPreservesNestedNot,
    leafBudgetRejected,
    branchBudgetRejected,
    configuredDepthRejected,
  };
};
