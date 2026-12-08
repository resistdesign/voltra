/** Static TypeInfo query validation for TypeInfoORMService. */

import { ListItemsConfig } from "../../../common/SearchTypes";
import { validateSearchCriteria } from "../../../common/SearchValidation";
import { TypeInfoDataItem } from "../../../common/TypeParsing/TypeInfo";
import type { ORMServiceContext } from "./ServiceContext";
import { getTypeInfo } from "./typeInfoUtils";
import { validateReadOperation } from "./validation";

/** Validate the complete query before any driver or index work. */
export const validateQuery = (
  service: ORMServiceContext,
  typeName: string,
  config: ListItemsConfig,
  selectedFields: (keyof TypeInfoDataItem)[] | undefined,
): void => {
  const info = getTypeInfo(service, typeName);
  const limits = service.config.indexing?.limits;
  const leaves =
    config.criteria !== undefined
      ? validateSearchCriteria(config.criteria, {
          maxDepth: limits?.maxExpressionDepth ?? 16,
          maxLeaves: limits?.maxLeafCount ?? 64,
          maxOrBranches: limits?.maxOrBranches ?? 32,
        })
      : [];
  const names = [
    info.primaryField,
    ...leaves.map((leaf) => leaf.fieldName),
    ...(config.sortFields ?? []).map((sort) => sort.field),
    ...(selectedFields ?? []),
  ];
  for (const name of names) {
    const field = typeof name === "string" ? info.fields?.[name] : undefined;
    if (
      !field ||
      !Object.hasOwn(info.fields ?? {}, name!) ||
      field.typeReference ||
      field.tags?.deniedOperations?.READ
    )
      throw new Error("QUERY_FIELD_ACCESS_DENIED");
  }
  validateReadOperation(service, typeName, [...new Set(names as string[])]);
};
