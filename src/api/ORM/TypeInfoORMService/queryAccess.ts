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
 * Prove universal item and referenced-value read access over this query scope.
 * Unknown owner prefixes remain conservative; unrelated types/fields do not
 * poison the proof. Runtime canonical access is still mandatory.
 */
export const hasUniversalQueryRead = async (
  service: ORMServiceContext,
  typeName: string,
  context?: TypeInfoORMContext,
  fields: string[] = [],
): Promise<boolean> => {
  if (!service.config.useDAC) return true;
  const role = await resolveAccessingRole(service, context),
    config = service.config.dacConfig;
  const constraints = await getFlattenedDACConstraints(
    role!,
    config.getDACRoleById,
    service.dacRoleCache,
  );
  if (config.getOwnerPrefix) {
    // A root prefix grant covers every owner; a deny within it needs a stronger proof.
    const root = config.itemResourcePathPrefix;
    const relevant = constraints.filter((c) =>
      c.resourcePath.every(
        (part, index) =>
          index >= root.length ||
          getValueIsWildcardSignifier(part) ||
          part === root[index],
      ),
    );
    return (
      !relevant.some((c) => c.type === DACConstraintType.DENY) &&
      relevant.some(
        (c) =>
          c.type === DACConstraintType.ALLOW &&
          c.pathIsPrefix &&
          c.resourcePath.length <= root.length,
      )
    );
  }
  const wildcard = { WILD_CARD: true }; // symbolic resource component; use predicate below, not DAC evaluation
  const paths = [
    TypeOperation.READ,
    OperationGroup.ALL_ITEM_OPERATIONS,
    OperationGroup.ALL_OPERATIONS,
  ].flatMap((operation) => {
    const base: unknown[] = [
      ...config.itemResourcePathPrefix,
      operation,
      typeName,
      wildcard,
    ];
    return [base, ...fields.map((field) => [...base, field, wildcard])];
  });
  const overlaps = (
    parts: unknown[],
    path: unknown[],
    prefix: boolean,
  ): boolean => {
    if (
      !prefix &&
      parts.length !== path.length &&
      !getValueIsWildcardSignifier(parts.at(-1))
    )
      return false;
    if (
      parts.length > path.length &&
      !getValueIsWildcardSignifier(parts.at(-1))
    )
      return false;
    return parts.every(
      (part, index) =>
        path[index] === wildcard ||
        getValueIsWildcardSignifier(part) ||
        part === path[index],
    );
  };
  if (
    constraints.some(
      (c) =>
        c.type === DACConstraintType.DENY &&
        paths.some((path) => overlaps(c.resourcePath, path, !!c.pathIsPrefix)),
    )
  )
    return false;
  return [paths[0], ...fields.map((_, index) => paths[index + 1])].every(
    (_path, slot) =>
      paths
        .filter((_, index) => index % (fields.length + 1) === slot)
        .some((path) =>
          constraints.some(
            (c) =>
              c.type === DACConstraintType.ALLOW &&
              (c.pathIsPrefix ||
                getValueIsWildcardSignifier(c.resourcePath.at(-1))) &&
              c.resourcePath.length <= path.length &&
              c.resourcePath.every(
                (part, index) =>
                  getValueIsWildcardSignifier(part) ||
                  (path[index] !== wildcard && part === path[index]),
              ),
          ),
        ),
  );
};

/** Safe independent order traversal for item/owner restricted scopes. No predicate pruning.
 * A prefix item grant includes boundary fields; any possible boundary-field deny
 * or field-only grant requires canonical bounded sorting instead. */
export const hasSafeQueryOrder = async (
  service: ORMServiceContext,
  typeName: string,
  fields: string[],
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
  const prefix = config.itemResourcePathPrefix;
  const relevant = constraints.filter((c) =>
    c.resourcePath.every(
      (part, index) =>
        index >= prefix.length ||
        getValueIsWildcardSignifier(part) ||
        part === prefix[index],
    ),
  );
  if (
    relevant.some(
      (c) =>
        c.type === DACConstraintType.DENY &&
        fields.some((field) => {
          const parts = c.resourcePath;
          // Only item-scope denials can safely be filtered in an independent order.
          const operations = [
            TypeOperation.READ,
            OperationGroup.ALL_ITEM_OPERATIONS,
            OperationGroup.ALL_OPERATIONS,
          ];
          // Owner prefixes may contain type/operation-looking strings. Every
          // possible read-type suffix must be safe; never assume the first
          // matching type label identifies the resource's actual type slot.
          const possibleTypes = parts.flatMap((part, index) =>
            index > prefix.length &&
            (part === typeName || getValueIsWildcardSignifier(part)) &&
            (operations.includes(parts[index - 1] as TypeOperation) ||
              getValueIsWildcardSignifier(parts[index - 1]))
              ? [index]
              : [],
          );
          if (!possibleTypes.length) return true;
          return possibleTypes.some(
            (typeIndex) =>
              parts.length > typeIndex + 2 &&
              (getValueIsWildcardSignifier(parts[typeIndex + 2]) ||
                parts[typeIndex + 2] === field),
          );
        }),
    )
  )
    return false;
  const allows = relevant.filter((c) => c.type === DACConstraintType.ALLOW);
  return (
    allows.length > 0 &&
    allows.every(
      (c) =>
        c.pathIsPrefix &&
        (c.resourcePath.at(-1) === typeName ||
          c.resourcePath.length <= prefix.length),
    )
  );
};
