import { ItemRelationshipInfoIdentifyingKeys } from "../../common/ItemRelationshipInfoTypes";
import {
  ComparisonOperators as Op,
  type SearchCriteria,
} from "../../common/SearchTypes";
import { doesTypeInfoDataItemMatchSearchCriteria as matches } from "../../common/SearchUtils";
import { validateSearchCriteria } from "../../common/SearchValidation";
import {
  type TypeInfoDataItem,
  type TypeInfoMap,
} from "../../common/TypeParsing/TypeInfo";
import { searchIndex } from "../Indexing/query";
import { TypeInfoORMService } from "./TypeInfoORMService";
import { InMemoryDataItemDBDriver } from "./drivers/InMemoryDataItemDBDriver";
import { StructuredInMemoryBackend } from "./drivers/InMemoryDataItemDBDriver/Indexing/StructuredInMemoryBackend";
import { InMemoryItemRelationshipDBDriver } from "./drivers/InMemoryItemRelationshipDBDriver";
import { criteriaToIndexExpression } from "./indexing/criteriaToIndexExpression";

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
