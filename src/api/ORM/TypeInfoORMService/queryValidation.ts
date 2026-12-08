/** Complete static TypeInfo query validation before any driver/index work. */
import {
  ComparisonOperators,
  type ListItemsConfig,
  type SearchCriteria,
  type RelationshipCriterion,
} from "../../../common/SearchTypes";
import {
  validateSearchCriteria,
  validateSearchFields,
} from "../../../common/SearchValidation";
import type { TypeInfoDataItem } from "../../../common/TypeParsing/TypeInfo";
import type { ORMServiceContext } from "./ServiceContext";
import { getTypeInfo, getIndexedFieldCapabilities } from "./typeInfoUtils";
import { validateReadOperation } from "./validation";

/** Validate scalar or relationship fields without weakening implicit identity checks. */
export const readableQueryField = (
  service: ORMServiceContext,
  typeName: string,
  name: string,
  relationship = false,
) => {
  const info = getTypeInfo(service, typeName);
  const field = Object.hasOwn(info.fields ?? {}, name)
    ? info.fields?.[name]
    : undefined;
  if (
    !field ||
    !!field.typeReference !== relationship ||
    field.tags?.deniedOperations?.READ
  )
    throw new Error("QUERY_FIELD_ACCESS_DENIED");
  validateReadOperation(service, typeName, [name]);
  return field;
};
/** Resolve a declared relation and its explicitly requested traversal types. */
export const resolveQueryRelationship = (
  service: ORMServiceContext,
  typeName: string,
  relation: RelationshipCriterion["related"],
) => {
  const field = readableQueryField(
    service,
    relation.fromTypeName,
    relation.fieldName,
    true,
  );
  if (typeof field.typeReference !== "string")
    throw new Error("INVALID_RELATIONSHIP");
  const toTypeName = field.typeReference;
  const rootType =
    relation.direction === "out" ? relation.fromTypeName : toTypeName;
  const memberType =
    relation.direction === "out" ? toTypeName : relation.fromTypeName;
  if (rootType !== typeName)
    throw new Error("QUERY_RELATIONSHIP_TYPE_MISMATCH");
  for (const type of [rootType, memberType]) {
    const info = getTypeInfo(service, type);
    readableQueryField(service, type, String(info.primaryField));
  }
  return {
    fromTypeName: relation.fromTypeName,
    toTypeName,
    fieldName: relation.fieldName,
    memberType,
    single: !field.array,
  };
};
/** Validate the whole tree, including forbidden operands under OR/NOT and nested projections. */
export const validateQuery = (
  service: ORMServiceContext,
  typeName: string,
  config: ListItemsConfig,
  selectedFields: (keyof TypeInfoDataItem)[] | undefined,
): void => {
  const limits = service.config.indexing?.limits;
  if (config.criteria !== undefined)
    validateSearchCriteria(config.criteria, {
      maxDepth: limits?.maxExpressionDepth ?? 16,
      maxLeaves: limits?.maxLeafCount ?? 64,
      maxOrBranches: limits?.maxOrBranches ?? 32,
    });
  const visit = (type: string, node?: SearchCriteria): void => {
    const info = getTypeInfo(service, type);
    readableQueryField(service, type, String(info.primaryField));
    if (!node) return;
    if ("and" in node || "or" in node) {
      for (const child of "and" in node ? node.and! : node.or!)
        visit(type, child);
    } else if ("not" in node) visit(type, node.not!);
    else if ("related" in node) {
      const definition = resolveQueryRelationship(service, type, node.related);
      if (node.related.item !== undefined) {
        const opposite = getTypeInfo(service, definition.memberType);
        if (
          typeof node.related.item !==
          opposite.fields?.[String(opposite.primaryField)]?.type
        )
          throw new Error("INVALID_RELATIONSHIP_IDENTITY");
      }
      visit(definition.memberType, node.related.criteria);
    } else if ("inQuery" in node) {
      const { fieldName, query } = node.inQuery;
      const left = readableQueryField(service, type, fieldName);
      const right = readableQueryField(service, query.typeName, query.select);
      if (
        left.array ||
        right.array ||
        !["string", "number", "boolean"].includes(left.type) ||
        left.type !== right.type
      )
        throw new Error("QUERY_SUBQUERY_INCOMPATIBLE_FIELDS");
      if (
        query.select !==
          String(getTypeInfo(service, query.typeName).primaryField) &&
        !getIndexedFieldCapabilities(service, query.typeName)[query.select]
          ?.exact
      )
        throw new Error("QUERY_SUBQUERY_EXACT_INDEX_REQUIRED");
      visit(query.typeName, query.criteria);
    } else {
      readableQueryField(service, type, node.fieldName);
      const text = [
        ComparisonOperators.LIKE,
        ComparisonOperators.NOT_LIKE,
        ComparisonOperators.STARTS_WITH,
        ComparisonOperators.ENDS_WITH,
        ComparisonOperators.DOES_NOT_START_WITH,
        ComparisonOperators.DOES_NOT_END_WITH,
        ComparisonOperators.CASE_INSENSITIVE_EQUALS,
        ComparisonOperators.CASE_INSENSITIVE_CONTAINS,
        ComparisonOperators.TEXT_EXACT,
        ComparisonOperators.TEXT_PHRASE,
        ComparisonOperators.TEXT_PREFIX,
        ComparisonOperators.TEXT_LOSSY,
      ];
      if (
        text.includes(node.operator) &&
        typeof node.value === "string" &&
        node.value.split(/\s+/).filter(Boolean).length >
          (limits?.maxTextTokens ?? 6)
      )
        throw new Error("INDEX_QUERY_BUDGET_EXCEEDED");
      const result = validateSearchFields(
        type,
        service.config.typeInfoMap,
        [node],
        true,
      );
      if (!result.valid) throw result;
    }
  };
  visit(typeName, config.criteria);
  for (const name of [
    ...(config.sortFields ?? []).map((s) => s.field),
    ...(selectedFields ?? []),
  ]) {
    if (typeof name !== "string") throw new Error("QUERY_FIELD_ACCESS_DENIED");
    readableQueryField(service, typeName, name);
  }
};
