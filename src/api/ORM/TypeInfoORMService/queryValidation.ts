/** Complete static TypeInfo query validation before any driver/index work. */
import {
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
  if (config.criteria !== undefined) validateSearchCriteria(config.criteria);
  const pending: Array<{ type: string; node?: SearchCriteria }> = [
    { type: typeName, node: config.criteria },
  ];
  while (pending.length) {
    const { type, node } = pending.pop()!;
    const info = getTypeInfo(service, type);
    readableQueryField(service, type, String(info.primaryField));
    if (!node) continue;
    if ("and" in node || "or" in node) {
      const children = "and" in node ? node.and! : node.or!;
      for (let index = children.length - 1; index >= 0; index--)
        pending.push({ type, node: children[index] });
    } else if ("not" in node) pending.push({ type, node: node.not });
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
      pending.push({
        type: definition.memberType,
        node: node.related.criteria,
      });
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
      pending.push({ type: query.typeName, node: query.criteria });
    } else {
      readableQueryField(service, type, node.fieldName);
      const result = validateSearchFields(
        type,
        service.config.typeInfoMap,
        [node],
        true,
      );
      if (!result.valid) throw result;
    }
  }
  for (const name of [
    ...(config.sortFields ?? []).map((s) => s.field),
    ...(selectedFields ?? []),
  ]) {
    if (typeof name !== "string") throw new Error("QUERY_FIELD_ACCESS_DENIED");
    readableQueryField(service, typeName, name);
  }
};
