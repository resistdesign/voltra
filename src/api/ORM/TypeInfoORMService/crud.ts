/** Internal crud for TypeInfoORMService. */

import {
  TypeInfoORMServiceError,
  TypeInfoORMUpdateConfig,
} from "../../../common/TypeInfoORM";
import {
  TypeInfoDataItem,
  TypeOperation,
} from "../../../common/TypeParsing/TypeInfo";
import { getErrorDescriptor } from "../../../common/TypeParsing/Validation";
import { DATA_ITEM_DB_DRIVER_ERRORS } from "../drivers/common";
import type { ORMServiceContext } from "./ServiceContext";
import { getDriverInternal } from "./driverUtils";
import { getCleanItem, getCleanSelectedFields } from "./itemUtils";
import {
  cleanupRelationships,
  ensureRelationshipCleanupSupported,
} from "./relationships";
import { getTypeInfo } from "./typeInfoUtils";
import {
  validate,
  validateDeleteOperation,
  validateReadOperation,
  validateUpdateConfig,
} from "./validation";

/**
 * Create a new item of the given type.
 * @param typeName Type name to create.
 * @param item Item payload to create.
 * @returns Primary field value for the created item.
 * */
export const createItem = async (
  service: ORMServiceContext,
  typeName: string,
  item: TypeInfoDataItem,
): Promise<any> => {
  validate(service, typeName, item, TypeOperation.CREATE);
  const driver = getDriverInternal(service, typeName);
  const cleanItem = getCleanItem(service, typeName, item);
  const newIdentifier = await driver.createItem(cleanItem);
  const { primaryField } = getTypeInfo(service, typeName);
  const indexedItem = {
    ...cleanItem,
    [primaryField as keyof TypeInfoDataItem]: newIdentifier,
  };

  await service.api.indexItemIndexes(typeName, indexedItem);

  return newIdentifier;
};

/** Read one canonical item, applying static TypeInfo restrictions and projection. */
export const readItem = async (
  service: ORMServiceContext,
  typeName: string,
  primaryFieldValue: any,
  selectedFields?: string[],
): Promise<Partial<TypeInfoDataItem>> => {
  const fields = getCleanSelectedFields(service, typeName, selectedFields);
  validateReadOperation(service, typeName, fields);
  const item = await getDriverInternal(service, typeName).readItem(
    primaryFieldValue,
    fields,
  );
  return getCleanItem(service, typeName, item, fields);
};

/** Patch canonical fields, preserving driver null/update semantics. Indexing needs authoritative before/after snapshots. */
export const updateItem = async (
  service: ORMServiceContext,
  typeName: string,
  item: TypeInfoDataItem,
  updateConfig?: TypeInfoORMUpdateConfig,
): Promise<boolean> => {
  validate(service, typeName, item, TypeOperation.UPDATE, true);
  validateUpdateConfig(service, typeName, item, updateConfig);
  const primary = String(getTypeInfo(service, typeName).primaryField),
    id = item?.[primary];
  if (id === undefined)
    throw {
      typeName,
      valid: false,
      error: getErrorDescriptor(
        TypeInfoORMServiceError.NO_PRIMARY_FIELD_VALUE_SUPPLIED,
      ),
      errorMap: {},
    };
  const driver = getDriverInternal(service, typeName),
    clean = getCleanItem(service, typeName, item);
  let previous: Partial<TypeInfoDataItem> | undefined;
  if (service.config.indexing) {
    try {
      previous = await driver.readItem(id);
    } catch (error: any) {
      if (error?.message !== DATA_ITEM_DB_DRIVER_ERRORS.ITEM_NOT_FOUND)
        throw error;
    }
  }
  const result = await driver.updateItem(id, clean, updateConfig);
  if (service.config.indexing) {
    const next = await driver.readItem(id);
    if (previous)
      await service.api.replaceItemIndexes(typeName, previous, next);
    else await service.api.indexItemIndexes(typeName, next);
  }
  return result;
};

/** Delete canonical data, its relationships and derived indexes. */
export const deleteItem = async (
  service: ORMServiceContext,
  typeName: string,
  primaryFieldValue: any,
): Promise<boolean> => {
  validateDeleteOperation(service, typeName, primaryFieldValue);
  ensureRelationshipCleanupSupported(service, typeName);
  const driver = getDriverInternal(service, typeName);
  let previous: Partial<TypeInfoDataItem> | undefined;
  if (service.config.indexing) {
    try {
      previous = await driver.readItem(primaryFieldValue);
    } catch (error: any) {
      if (error?.message !== DATA_ITEM_DB_DRIVER_ERRORS.ITEM_NOT_FOUND)
        throw error;
    }
  }
  let result = false;
  try {
    result = await driver.deleteItem(primaryFieldValue);
  } catch (error: any) {
    if (error?.message !== DATA_ITEM_DB_DRIVER_ERRORS.ITEM_NOT_FOUND)
      throw error;
  }
  // Missing canonical data on a retry must not skip residual relationship/index cleanup.
  await cleanupRelationships(service, {
    fromTypeName: typeName,
    fromTypePrimaryFieldValue: primaryFieldValue,
  });
  if (service.config.indexing)
    await service.api.removeItemIndexes(
      typeName,
      previous ?? {
        [String(getTypeInfo(service, typeName).primaryField)]:
          primaryFieldValue,
      },
    );
  return result;
};
