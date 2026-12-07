/** Internal crud for TypeInfoORMService. */

import {
  TypeInfoORMContext,
  TypeInfoORMServiceError,
  TypeInfoORMUpdateConfig,
} from "../../../common/TypeInfoORM";
import {
  TypeInfoDataItem,
  TypeOperation,
} from "../../../common/TypeParsing/TypeInfo";
import {
  getErrorDescriptor,
  TypeInfoValidationResults,
} from "../../../common/TypeParsing/Validation";
import { mergeDACDataItemResourceAccessResultMaps } from "../DACUtils";
import { DATA_ITEM_DB_DRIVER_ERRORS } from "../drivers/common";
import type { ORMServiceContext } from "./ServiceContext";
import { getItemDACValidation } from "./access";
import { getDriverInternal } from "./driverUtils";
import { getCleanItem, getCleanSelectedFields } from "./itemUtils";
import { cleanupRelationships } from "./relationships";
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

/**
 * Read an existing item of the given type.
 * @param typeName Type name to read.
 * @param primaryFieldValue Primary field value to fetch.
 * @param selectedFields Optional fields to select.
 * @returns Cleaned item data.
 * */
export const readItem = async (
  service: ORMServiceContext,
  typeName: string,
  primaryFieldValue: any,
  selectedFields?: string[],
  context?: TypeInfoORMContext,
): Promise<Partial<TypeInfoDataItem>> => {
  const cleanSelectedFields = getCleanSelectedFields(
    service,
    typeName,
    selectedFields,
  );

  validateReadOperation(service, typeName, cleanSelectedFields);

  const { useDAC } = service.config;
  const driver = getDriverInternal(service, typeName);
  const item = await driver.readItem(
    primaryFieldValue,
    // SECURITY: Dac validation could fail when `item` is missing unselected fields.
    // CANNOT pass selected fields to `driver` when DAC is enabled.
    useDAC ? undefined : cleanSelectedFields,
  );
  const {
    allowed: readAllowed,
    denied: readDenied,
    fieldsResources = {},
  } = await getItemDACValidation(
    service,
    item,
    typeName,
    TypeOperation.READ,
    context,
  );

  if (readDenied || !readAllowed) {
    throw {
      message: TypeInfoORMServiceError.INVALID_OPERATION,
      typeName,
      primaryFieldValue,
      selectedFields,
    };
  } else {
    const cleanItem = getCleanItem(
      service,
      typeName,
      item,
      fieldsResources,
      cleanSelectedFields,
    );

    return cleanItem;
  }
};

/**
 * Update an existing item of the given type.
 *
 * This update will always act as a **patch**.
 * Use `null` to signify the deletion of a field.
 * Assign values to **all** fields to perform a **replacement**.
 *
 * The `item` **must always** contain its **primary field value**.
 * @param typeName Type name to update.
 * @param item Item payload to update.
 * @param updateConfig Optional per-field operator config.
 * @returns True when the update succeeded.
 * */
export const updateItem = async (
  service: ORMServiceContext,
  typeName: string,
  item: TypeInfoDataItem,
  updateConfig?: TypeInfoORMUpdateConfig,
  context?: TypeInfoORMContext,
): Promise<boolean> => {
  validate(service, typeName, item, TypeOperation.UPDATE, true);
  validateUpdateConfig(service, typeName, item, updateConfig);

  const { primaryField } = getTypeInfo(service, typeName);
  const primaryFieldValue =
    typeof item === "object" && item !== null
      ? item[primaryField as keyof TypeInfoDataItem]
      : undefined;

  if (typeof primaryFieldValue === "undefined") {
    const validationResults: TypeInfoValidationResults = {
      typeName,
      valid: false,
      error: getErrorDescriptor(
        TypeInfoORMServiceError.NO_PRIMARY_FIELD_VALUE_SUPPLIED,
      ),
      errorMap: {},
    };

    throw validationResults;
  } else {
    const driver = getDriverInternal(service, typeName);
    const initialCleanItem = getCleanItem(service, typeName, item, {});
    const {
      allowed: updateAllowed,
      denied: updateDenied,
      fieldsResources = {},
    } = await getItemDACValidation(
      service,
      initialCleanItem,
      typeName,
      TypeOperation.UPDATE,
      context,
    );

    if (updateDenied || !updateAllowed) {
      throw {
        message: TypeInfoORMServiceError.INVALID_OPERATION,
        typeName,
        item,
      };
    } else {
      // SECURITY: Update could potentially delete fields. Use `fieldsResources` from `TypeOperation.DELETE` to prevent this issue.
      const { fieldsResources: fieldsResourcesForDeleteOperation = {} } =
        await getItemDACValidation(
          service,
          initialCleanItem,
          typeName,
          TypeOperation.DELETE,
          context,
        );
      const fieldsResourcesForUpdateOperationForNullFields = Object.keys(
        initialCleanItem,
      ).reduce((acc, fN) => {
        const deleteFieldResource = fieldsResourcesForDeleteOperation[fN];
        if (initialCleanItem[fN] === null && deleteFieldResource) {
          return {
            ...acc,
            [fN]: deleteFieldResource,
          };
        }

        return acc;
      }, {});
      const { fieldsResources: mergedFieldsResources = {} } =
        mergeDACDataItemResourceAccessResultMaps(
          {
            allowed: true,
            denied: false,
            fieldsResources,
          },
          {
            allowed: true,
            denied: false,
            fieldsResources: fieldsResourcesForUpdateOperationForNullFields,
          },
        );
      const cleanItem = getCleanItem(
        service,
        typeName,
        item,
        mergedFieldsResources,
      );
      let existingItem: Partial<TypeInfoDataItem> | undefined;
      try {
        existingItem = await driver.readItem(primaryFieldValue);
      } catch (error: any) {
        if (error?.message !== DATA_ITEM_DB_DRIVER_ERRORS.ITEM_NOT_FOUND) {
          throw error;
        }
      }
      const result = await driver.updateItem(
        primaryFieldValue,
        cleanItem,
        updateConfig,
      );
      const updatedItem = await driver.readItem(primaryFieldValue);

      if (existingItem) {
        await service.api.replaceItemIndexes(
          typeName,
          existingItem,
          updatedItem,
        );
      } else {
        await service.api.indexItemIndexes(typeName, updatedItem);
      }

      return result;
    }
  }
};

/**
 * Delete an existing item of the given type.
 * @param typeName Type name to delete.
 * @param primaryFieldValue Primary field value to delete.
 * @returns True when the delete succeeded.
 * */
export const deleteItem = async (
  service: ORMServiceContext,
  typeName: string,
  primaryFieldValue: any,
  context?: TypeInfoORMContext,
): Promise<boolean> => {
  validateDeleteOperation(service, typeName, primaryFieldValue);
  const driver = getDriverInternal(service, typeName);
  const existingItem = await driver.readItem(primaryFieldValue);
  const { allowed: deleteAllowed, denied: deleteDenied } =
    await getItemDACValidation(
      service,
      existingItem,
      typeName,
      TypeOperation.DELETE,
      context,
    );

  if (deleteDenied || !deleteAllowed) {
    throw {
      message: TypeInfoORMServiceError.INVALID_OPERATION,
      typeName,
      primaryFieldValue,
    };
  } else {
    const result = await driver.deleteItem(primaryFieldValue);

    await cleanupRelationships(service, {
      fromTypeName: typeName,
      fromTypePrimaryFieldValue: primaryFieldValue,
    });
    await service.api.removeItemIndexes(typeName, existingItem);

    return result;
  }
};
