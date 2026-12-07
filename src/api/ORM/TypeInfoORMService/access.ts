/** Internal access for TypeInfoORMService. */

import { BaseItemRelationshipInfo } from "../../../common/ItemRelationshipInfoTypes";
import {
  OperationGroup,
  RelationshipOperation,
  TypeInfoORMContext,
  TypeInfoORMServiceError,
} from "../../../common/TypeInfoORM";
import {
  LiteralValue,
  TypeInfoDataItem,
  TypeOperation,
} from "../../../common/TypeParsing/TypeInfo";
import {
  DACAccessResult,
  DACDataItemResourceAccessResultMap,
  DACRole,
  getResourceAccessByDACRole,
  mergeDACAccessResults,
} from "../../DataAccessControl";
import {
  getDACRoleHasAccessToDataItem,
  getItemRelationshipDACResourcePath,
} from "../DACUtils";
import type { ORMServiceContext } from "./ServiceContext";
import { getTypeInfo } from "./typeInfoUtils";

export const resolveAccessingRole = async (
  service: ORMServiceContext,
  context?: TypeInfoORMContext,
): Promise<DACRole | undefined> => {
  const { useDAC } = service.config;

  if (!useDAC) {
    return undefined;
  }

  const { dacConfig } = service.config;

  if (!context) {
    throw new Error(TypeInfoORMServiceError.MISSING_ACCESSING_ROLE);
  }

  const rootRole = await dacConfig.getDACRoleById(context.accessingRoleId);

  if (!rootRole) {
    throw new Error(TypeInfoORMServiceError.MISSING_ACCESSING_ROLE);
  }

  return rootRole;
};

export const getItemDACValidation = async (
  service: ORMServiceContext,
  /**
   * Item to evaluate for access.
   */
  item: Partial<TypeInfoDataItem>,
  /**
   * Type name for the item.
   */
  typeName: string,
  /**
   * Operation being evaluated.
   */
  typeOperation: TypeOperation,
  /**
   * Optional access context for the call.
   */
  context?: TypeInfoORMContext,
): Promise<DACDataItemResourceAccessResultMap> => {
  const { useDAC } = service.config;

  if (useDAC) {
    const typeInfo = getTypeInfo(service, typeName);
    const { dacConfig } = service.config;
    const { itemResourcePathPrefix, getDACRoleById, getOwnerPrefix } =
      dacConfig;
    const accessingRole = await resolveAccessingRole(service, context);
    const { primaryField } = typeInfo;
    const primaryFieldValue =
      typeof primaryField === "string" &&
      typeof item === "object" &&
      item !== null
        ? (item[primaryField as keyof TypeInfoDataItem] as LiteralValue)
        : undefined;
    const ownerPrefix =
      getOwnerPrefix && typeof primaryFieldValue !== "undefined"
        ? await getOwnerPrefix(typeName, primaryFieldValue)
        : undefined;
    const itemPrefix = [...itemResourcePathPrefix, ...(ownerPrefix ?? [])];

    return getDACRoleHasAccessToDataItem(
      itemPrefix,
      [
        typeOperation,
        OperationGroup.ALL_ITEM_OPERATIONS,
        OperationGroup.ALL_OPERATIONS,
      ],
      typeName,
      item,
      typeInfo,
      accessingRole as DACRole,
      getDACRoleById,
      service.dacRoleCache,
    );
  } else {
    return {
      allowed: true,
      denied: false,
      fieldsResources: {},
    };
  }
};

export const getRelationshipDACValidation = async (
  service: ORMServiceContext,
  /**
   * Relationship to evaluate for access.
   */
  itemRelationship: BaseItemRelationshipInfo,
  /**
   * Relationship operation being evaluated.
   */
  relationshipOperation: RelationshipOperation,
  /**
   * Optional access context for the call.
   */
  context?: TypeInfoORMContext,
  /**
   * Optional relationship resource path prefix override.
   */
  relationshipPrefixOverride?: LiteralValue[],
): Promise<DACAccessResult> => {
  const { useDAC } = service.config;

  if (useDAC) {
    const { dacConfig } = service.config;
    const { relationshipResourcePathPrefix, getDACRoleById } = dacConfig;
    const effectivePrefix =
      relationshipPrefixOverride ?? relationshipResourcePathPrefix;
    const accessingRole = await resolveAccessingRole(service, context);

    const [
      operationAccess,
      allRelationshipOperationsAccess,
      allOperationsAccess,
    ] = await Promise.all([
      getResourceAccessByDACRole(
        getItemRelationshipDACResourcePath(
          effectivePrefix,
          relationshipOperation,
          itemRelationship,
        ),
        accessingRole as DACRole,
        getDACRoleById,
        service.dacRoleCache,
      ),
      getResourceAccessByDACRole(
        getItemRelationshipDACResourcePath(
          effectivePrefix,
          OperationGroup.ALL_RELATIONSHIP_OPERATIONS,
          itemRelationship,
        ),
        accessingRole as DACRole,
        getDACRoleById,
        service.dacRoleCache,
      ),
      getResourceAccessByDACRole(
        getItemRelationshipDACResourcePath(
          effectivePrefix,
          OperationGroup.ALL_OPERATIONS,
          itemRelationship,
        ),
        accessingRole as DACRole,
        getDACRoleById,
        service.dacRoleCache,
      ),
    ]);

    return mergeDACAccessResults(
      operationAccess,
      allRelationshipOperationsAccess,
      allOperationsAccess,
    );
  } else {
    return {
      allowed: true,
      denied: false,
    };
  }
};

export const getRelationshipEndpointDACValidation = async (
  service: ORMServiceContext,
  relationshipItem: BaseItemRelationshipInfo,
  relationshipOperation: RelationshipOperation,
  relatedTypeName: string,
  context?: TypeInfoORMContext,
): Promise<DACAccessResult> => {
  const { useDAC } = service.config;

  if (!useDAC) {
    return {
      allowed: true,
      denied: false,
    };
  }

  const { dacConfig } = service.config;
  const { relationshipResourcePathPrefix, getOwnerPrefix } = dacConfig;

  if (!getOwnerPrefix) {
    return {
      allowed: true,
      denied: false,
    };
  }

  const { fromTypeName, fromTypePrimaryFieldValue, toTypePrimaryFieldValue } =
    relationshipItem;
  const [fromPrefix, toPrefix] = await Promise.all([
    getOwnerPrefix(fromTypeName, fromTypePrimaryFieldValue),
    getOwnerPrefix(relatedTypeName, toTypePrimaryFieldValue),
  ]);

  const fromAccess = await getRelationshipDACValidation(
    service,
    relationshipItem,
    relationshipOperation,
    context,
    [...relationshipResourcePathPrefix, ...(fromPrefix ?? [])],
  );
  const toAccess = await getRelationshipDACValidation(
    service,
    relationshipItem,
    relationshipOperation,
    context,
    [...relationshipResourcePathPrefix, ...(toPrefix ?? [])],
  );

  return {
    allowed: fromAccess.allowed && toAccess.allowed,
    denied: fromAccess.denied || toAccess.denied,
  };
};
