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
  DACConstraintType,
  getFlattenedDACConstraints,
  getResourceAccessByDACRole,
  getValueIsWildcardSignifier,
  mergeDACAccessResults,
} from "../../DataAccessControl";
import type { ORMServiceContext } from "./ServiceContext";
import { resolveAccessingRole } from "./access";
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
 * Predicate-index pruning is safe only with a static proof that no item/value
 * can be hidden by this role. Otherwise raw index work could become a protected
 * value oracle through budgets or planning errors; enumerate/authenticate first.
 */
export const hasUniversalQueryRead = async (
  service: ORMServiceContext,
  typeName: string,
  context?: TypeInfoORMContext,
): Promise<boolean> => {
  if (!service.config.useDAC) return true;
  const role = await resolveAccessingRole(service, context);
  const config = service.config.dacConfig;
  const constraints = await getFlattenedDACConstraints(
    role!,
    config.getDACRoleById,
    service.dacRoleCache,
  );
  if (
    constraints.some((constraint) => constraint.type === DACConstraintType.DENY)
  )
    return false;
  const paths = config.getOwnerPrefix
    ? [config.itemResourcePathPrefix]
    : [
        config.itemResourcePathPrefix,
        ...[
          TypeOperation.READ,
          OperationGroup.ALL_ITEM_OPERATIONS,
          OperationGroup.ALL_OPERATIONS,
        ].map((operation) => [
          ...config.itemResourcePathPrefix,
          operation,
          typeName,
        ]),
      ];
  return constraints.some((constraint) => {
    const parts = constraint.resourcePath;
    if (!constraint.pathIsPrefix && !getValueIsWildcardSignifier(parts.at(-1)))
      return false;
    return paths.some((path) => {
      const covers =
        parts.length <= path.length ||
        (parts.length === path.length + 1 &&
          getValueIsWildcardSignifier(parts.at(-1)));
      return (
        covers &&
        parts.every(
          (part, index) =>
            getValueIsWildcardSignifier(part) || part === path[index],
        )
      );
    });
  });
};
