/** Internal item utils for TypeInfoORMService. */

import { TypeInfoDataItem } from "../../../common/TypeParsing/TypeInfo";
import {
  removeNonexistentFieldsFromDataItem,
  removeNonexistentFieldsFromSelectedFields,
  removeTypeReferenceFieldsFromDataItem,
  removeTypeReferenceFieldsFromSelectedFields,
  removeUnselectedFieldsFromDataItem,
} from "../../../common/TypeParsing/Utils";
import { DACAccessResult } from "../../DataAccessControl";
import type { ORMServiceContext } from "./ServiceContext";
import { getTypeInfo } from "./typeInfoUtils";

/**
 * @returns Cleaned item with selected fields and DAC constraints applied.
 */
export const getCleanItem = (
  service: ORMServiceContext,
  /**
   * Type name used to look up TypeInfo.
   */
  typeName: string,
  /**
   * Item to clean.
   */
  item: Partial<TypeInfoDataItem>,
  /**
   * Optional DAC field resource map.
   */
  dacFieldResources?: Partial<Record<keyof TypeInfoDataItem, DACAccessResult>>,
  /**
   * Optional selected fields to include.
   */
  selectedFields?: (keyof TypeInfoDataItem)[],
): Partial<TypeInfoDataItem> => {
  const typeInfo = getTypeInfo(service, typeName);
  const cleanSelectedFields = getCleanSelectedFields(
    service,
    typeName,
    selectedFields,
  );
  const itemCleanedByTypeInfo = removeUnselectedFieldsFromDataItem(
    removeTypeReferenceFieldsFromDataItem(
      typeInfo,
      removeNonexistentFieldsFromDataItem(typeInfo, item),
    ),
    cleanSelectedFields,
  );

  if (dacFieldResources) {
    const itemCleanedByDAC: Partial<TypeInfoDataItem> = {};

    for (const fN in itemCleanedByTypeInfo) {
      const fR = dacFieldResources[fN];

      if (fR) {
        const { allowed, denied } = fR;

        if (allowed && !denied) {
          itemCleanedByDAC[fN] = itemCleanedByTypeInfo[fN];
        }
      } else {
        itemCleanedByDAC[fN] = itemCleanedByTypeInfo[fN];
      }
    }

    return itemCleanedByDAC;
  } else {
    return itemCleanedByTypeInfo;
  }
};

/**
 * @returns Sanitized selected fields or undefined for all fields.
 */
export const getCleanSelectedFields = (
  service: ORMServiceContext,
  /**
   * Type name used to look up TypeInfo.
   */
  typeName: string,
  /**
   * Optional selected fields to include.
   */
  selectedFields?: (keyof TypeInfoDataItem)[],
): (keyof TypeInfoDataItem)[] | undefined => {
  const typeInfo = getTypeInfo(service, typeName);
  const { primaryField } = typeInfo;

  let cleanSelectedFields =
    removeTypeReferenceFieldsFromSelectedFields<TypeInfoDataItem>(
      typeInfo,
      removeNonexistentFieldsFromSelectedFields<TypeInfoDataItem>(
        typeInfo,
        selectedFields,
      ),
    );

  if (
    primaryField &&
    Array.isArray(cleanSelectedFields) &&
    !cleanSelectedFields.includes(primaryField)
  ) {
    // IMPORTANT: Ensure that the primary field is always included in the selected fields.
    cleanSelectedFields = [...cleanSelectedFields, primaryField];
  }

  return cleanSelectedFields;
};
