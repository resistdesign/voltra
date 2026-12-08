import { typeIdentityField } from "../../Indexing/typeIdentity";
/** Internal index fields for TypeInfoORMService. */

import { TypeInfoDataItem } from "../../../common/TypeParsing/TypeInfo";
import { removeTypeReferenceFieldsFromDataItem } from "../../../common/TypeParsing/Utils";
import { qualifyIndexField } from "../../Indexing/fieldQualification";
import type { StructuredDocFieldsRecord } from "../../Indexing/structured/StructuredIndexRecords";
import type {
  StructuredOccupancyFieldMap,
  StructuredWriteContext,
} from "../../Indexing/structured/StructuredOccupancy";
import type { WhereValue } from "../../Indexing/structured/Types";
import type { ORMServiceContext } from "./ServiceContext";
import { getCleanItem } from "./itemUtils";
import { getIndexedFieldCapabilities, getTypeInfo } from "./typeInfoUtils";

/**
 * @param value Value to check.
 * @returns True when the value is a supported structured value.
 */
export const isIndexValue = (value: unknown): value is WhereValue =>
  value === null ||
  typeof value === "string" ||
  typeof value === "number" ||
  typeof value === "boolean";

/**
 * @returns Structured fields record for indexing.
 */
export const buildIndexValueFields = (
  service: ORMServiceContext,
  /**
   * Type name for field mapping.
   */
  typeName: string,
  /**
   * Item to extract structured fields from.
   */
  item: Partial<TypeInfoDataItem>,
): StructuredDocFieldsRecord => {
  const typeInfo = getTypeInfo(service, typeName);
  const capabilities = getIndexedFieldCapabilities(service, typeName);
  const withoutRefs = removeTypeReferenceFieldsFromDataItem(typeInfo, item);
  const fields: StructuredDocFieldsRecord = {
    [typeIdentityField(typeName)]: true,
  };

  for (const [fieldName, value] of Object.entries(withoutRefs)) {
    const capability = capabilities[fieldName];
    if (
      !capability ||
      (!capability.exact && !capability.membership && !capability.range)
    ) {
      continue;
    }

    if (typeof value === "undefined") {
      continue;
    }

    const mappedField = capability.field ?? fieldName;
    const qualifiedField = qualifyIndexField(typeName, mappedField);
    if (qualifiedField === typeIdentityField(typeName))
      throw new Error("Reserved type identity index field.");

    if (Array.isArray(value)) {
      const filtered = value.filter((entry) => isIndexValue(entry));
      if (filtered.length > 0) {
        fields[qualifiedField] = filtered as WhereValue[];
      }
      continue;
    }

    if (isIndexValue(value)) {
      fields[qualifiedField] = value;
    }
  }

  return fields;
};

/** Build qualified Link & Lock field metadata, including optional fields. */
export const buildIndexWriteContext = (
  service: ORMServiceContext,
  typeName: string,
): StructuredWriteContext => {
  const occupancyFields: StructuredOccupancyFieldMap = {};

  for (const [fieldName, capability] of Object.entries(
    getIndexedFieldCapabilities(service, typeName),
  )) {
    if (!capability.range) continue;
    occupancyFields[
      qualifyIndexField(typeName, capability.field ?? fieldName)
    ] = {
      type: capability.range.valueType,
      ...(capability.range.decimal ? { decimal: true } : {}),
    };
  }

  return { typeName, occupancyFields };
};

/**
 * @returns Item snapshot normalized for indexing operations.
 */
export const getIndexedItemSnapshot = (
  service: ORMServiceContext,
  /**
   * Type name used to clean the item.
   */
  typeName: string,
  /**
   * Item snapshot to normalize.
   */
  item: Partial<TypeInfoDataItem>,
): Partial<TypeInfoDataItem> => getCleanItem(service, typeName, item);
