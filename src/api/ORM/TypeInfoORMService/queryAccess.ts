/** Internal query access for TypeInfoORMService. */

import { ListItemsConfig } from "../../../common/SearchTypes";
import { validateSearchCriteria } from "../../../common/SearchValidation";
import {
  OperationGroup,
  TypeInfoORMContext,
} from "../../../common/TypeInfoORM";
import {
  TypeInfoDataItem,
  TypeOperation,
} from "../../../common/TypeParsing/TypeInfo";
import {
  getResourceAccessByDACRole,
  mergeDACAccessResults,
} from "../../DataAccessControl";
import type { ORMServiceContext } from "./ServiceContext";
import { getItemDACValidation, resolveAccessingRole } from "./access";
import { getTypeInfo } from "./typeInfoUtils";
import { validateReadOperation } from "./validation";

/** Validate the complete query before any driver or index work. */
export const validateQueryAccess = async (
  service: ORMServiceContext,
  typeName: string,
  config: ListItemsConfig,
  selectedFields: (keyof TypeInfoDataItem)[] | undefined,
  context?: TypeInfoORMContext,
): Promise<void> => {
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
  if (service.config.useDAC) {
    const { itemResourcePathPrefix, getDACRoleById, getOwnerPrefix } =
      service.config.dacConfig;
    const role = await resolveAccessingRole(service, context);
    // Owner-specific restrictions are resolved against each canonical item.
    if (!getOwnerPrefix) {
      for (const suffix of [
        [],
        ...names.map((name) => ["*", name as string, "*"]),
      ]) {
        const results = await Promise.all(
          [
            TypeOperation.READ,
            OperationGroup.ALL_ITEM_OPERATIONS,
            OperationGroup.ALL_OPERATIONS,
          ].map((operation) =>
            getResourceAccessByDACRole(
              [...itemResourcePathPrefix, operation, typeName, ...suffix],
              role!,
              getDACRoleById,
              service.dacRoleCache,
            ),
          ),
        );
        if (mergeDACAccessResults(...results).denied)
          throw new Error("QUERY_ACCESS_DENIED");
      }
    }
  }
};

/**
 * Unknown/denied predicate or order values exclude the item from the query's
 * visible universe before evaluating any Boolean branch (including NOT).
 */
export const isQueryItemVisible = async (
  service: ORMServiceContext,
  typeName: string,
  item: Partial<TypeInfoDataItem>,
  config: ListItemsConfig,
  context?: TypeInfoORMContext,
): Promise<boolean> => {
  if (!service.config.useDAC) return true;
  const access = await getItemDACValidation(
    service,
    item,
    typeName,
    TypeOperation.READ,
    context,
  );
  if (!access.allowed || access.denied) return false;
  const leaves = config.criteria ? validateSearchCriteria(config.criteria) : [];
  const names = [
    ...leaves.map((leaf) => leaf.fieldName),
    ...(config.sortFields ?? []).map((sort) => sort.field!),
  ];
  return names.every(
    (name) =>
      access.fieldsResources?.[name]?.allowed &&
      !access.fieldsResources[name].denied,
  );
};
