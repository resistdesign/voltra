/** Internal type info utils for TypeInfoORMService. */

import { ListItemsConfig } from "../../../common/SearchTypes";
import { TypeInfoORMServiceError } from "../../../common/TypeInfoORM";
import { TypeInfo } from "../../../common/TypeParsing/TypeInfo";
import { qualifyIndexField } from "../../Indexing/fieldQualification";
import { type IndexedFieldCapabilities } from "../../Indexing/query";
import type { ORMServiceContext } from "./ServiceContext";

/**
 * @param typeName Type name to resolve.
 * @returns Type info for the requested type.
 */
export const getTypeInfo = (
  service: ORMServiceContext,
  typeName: string,
): TypeInfo => {
  const typeInfo = Object.hasOwn(service.config.typeInfoMap, typeName)
    ? service.config.typeInfoMap[typeName] : undefined;

  if (!typeInfo) {
    throw {
      message: TypeInfoORMServiceError.INVALID_TYPE_INFO,
      typeName,
    };
  } else {
    const { primaryField } = typeInfo;

    if (typeof primaryField === "undefined") {
      throw {
        message: TypeInfoORMServiceError.TYPE_INFO_MISSING_PRIMARY_FIELD,
        typeName,
      };
    }
  }

  return typeInfo;
};

/** Resolve all configured field capabilities for a type. */
export const getIndexedFieldCapabilities = (
  service: ORMServiceContext,
  typeName: string,
): Record<string, IndexedFieldCapabilities> =>
  service.config.indexing?.fieldsByType?.[typeName] ?? {};

/** Resolve deterministic, deduplicated fields for mutation operations. */
export const resolveIndexFields = (
  service: ORMServiceContext,
  typeName: string,
  override?: string[],
): string[] =>
  Array.from(
    new Set(
      (override ?? Object.keys(getIndexedFieldCapabilities(service, typeName)))
        .map((field) => field.trim())
        .filter(Boolean),
    ),
  ).sort();

/** Resolve the complete logical tuple and its physical field mappings. */
export const resolveIndexOrderBy = (
  service: ORMServiceContext,
  typeName: string,
  sortFields: ListItemsConfig["sortFields"],
): import("../../Indexing/query").IndexOrderBy[] =>
  (sortFields ?? []).map(({ field, reverse }) => {
    if (!field) throw new Error("QUERY_FIELD_ACCESS_DENIED");
    const info = getTypeInfo(service, typeName).fields?.[field];
    if (!info || info.array || info.typeReference)
      throw new Error("QUERY_ORDER_REQUIRES_SCALAR_FIELD");
    const capability = getIndexedFieldCapabilities(service, typeName)[field];
    return {
      field: qualifyIndexField(typeName, capability?.field ?? field),
      reverse,
      optional: info.optional,
      valueType:
        info.type === "string" ||
        info.type === "number" ||
        info.type === "boolean"
          ? info.type
          : undefined,
    };
  });
