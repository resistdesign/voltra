/** Internal validation for TypeInfoORMService. */

import {
  BaseItemRelationshipInfo,
  ItemRelationshipInfoKeys,
  ItemRelationshipInfoType,
} from "../../../common/ItemRelationshipInfoTypes";
import { validateRelationshipItem } from "../../../common/ItemRelationships";
import {
  TypeInfoORMServiceError,
  TypeInfoORMUpdateConfig,
  TypeInfoORMUpdateOperators,
} from "../../../common/TypeInfoORM";
import {
  TypeInfo,
  TypeInfoDataItem,
  TypeOperation,
} from "../../../common/TypeParsing/TypeInfo";
import {
  ERROR_MESSAGE_CONSTANTS,
  getErrorDescriptor,
  getNoErrorDescriptor,
  getValidityValue,
  RelationshipValidationType,
  TypeInfoValidationResults,
  validateTypeInfoValue,
  validateTypeOperationAllowed,
} from "../../../common/TypeParsing/Validation";
import type { ORMServiceContext } from "./ServiceContext";
import { getCleanSelectedFields } from "./itemUtils";
import { getTypeInfo } from "./typeInfoUtils";

/**
 * @returns Nothing (throws on invalid operations).
 */
export const validateReadOperation = (
  service: ORMServiceContext,
  /**
   * Type name to validate for read.
   */
  typeName: string,
  /**
   * Optional selected fields to validate.
   */
  selectedFields?: (keyof TypeInfoDataItem)[],
) => {
  const typeInfo = getTypeInfo(service, typeName);
  const { fields = {} } = typeInfo;
  const cleanSelectedFields = getCleanSelectedFields(
    service,
    typeName,
    selectedFields,
  );
  const results: TypeInfoValidationResults = {
    typeName,
    valid: !!typeInfo,
    error: !!typeInfo
      ? getNoErrorDescriptor()
      : getErrorDescriptor(ERROR_MESSAGE_CONSTANTS.TYPE_DOES_NOT_EXIST),
    errorMap: {},
  };
  const {
    valid: operationValid,
    error: operationError,
    errorMap: operationErrorMap,
  } = validateTypeOperationAllowed(
    typeName,
    cleanSelectedFields ? cleanSelectedFields : Object.keys(fields),
    TypeOperation.READ,
    typeInfo,
  );

  results.valid = getValidityValue(results.valid, operationValid);
  results.error = operationError;

  for (const oE in operationErrorMap) {
    const existingError = results.errorMap[oE] ?? [];

    results.errorMap[oE] = existingError
      ? [...existingError, ...operationErrorMap[oE]]
      : operationErrorMap[oE];
  }

  if (!operationValid && operationError.code !== ERROR_MESSAGE_CONSTANTS.NONE) {
    results.error = operationError;
  }

  if (!results.valid) {
    throw results;
  }
};

/**
 * @returns Nothing (throws on invalid items).
 */
export const validate = (
  service: ORMServiceContext,
  /**
   * Type name to validate.
   */
  typeName: string,
  /**
   * Item to validate.
   */
  item: TypeInfoDataItem,
  /**
   * Operation being validated.
   */
  typeOperation: TypeOperation,
  /**
   * Whether the item is a partial update.
   */
  itemIsPartial?: boolean,
) => {
  const validationResults = validateTypeInfoValue(
    item,
    typeName,
    service.config.typeInfoMap,
    true,
    service.config.customValidators,
    typeOperation,
    RelationshipValidationType.STRICT_EXCLUDE,
    itemIsPartial,
  );

  if (!validationResults.valid) {
    throw validationResults;
  }
};

/**
 * Validate a delete operation against only the item's primary field.
 *
 * Delete receives an identity, not a complete item. The primary field still
 * needs its normal operation and value validation, but unrelated required
 * fields must not participate.
 */
export const validateDeleteOperation = (
  service: ORMServiceContext,
  typeName: string,
  primaryFieldValue: any,
): void => {
  const typeInfo = getTypeInfo(service, typeName);
  const { fields = {}, primaryField } = typeInfo;
  const primaryFieldName = String(primaryField);
  const primaryFieldInfo = fields[primaryFieldName];
  const deleteTypeInfo: TypeInfo = {
    ...typeInfo,
    fields: primaryFieldInfo ? { [primaryFieldName]: primaryFieldInfo } : {},
    unionFieldSets: undefined,
  };
  const validationResults = validateTypeInfoValue(
    { [primaryFieldName]: primaryFieldValue },
    typeName,
    {
      ...service.config.typeInfoMap,
      [typeName]: deleteTypeInfo,
    },
    true,
    service.config.customValidators,
    TypeOperation.DELETE,
    RelationshipValidationType.STRICT_EXCLUDE,
  );

  if (!validationResults.valid) {
    throw validationResults;
  }
};

/**
 * Validate update operator config against the target TypeInfo fields.
 */
export const validateUpdateConfig = (
  service: ORMServiceContext,
  typeName: string,
  item: TypeInfoDataItem,
  updateConfig?: TypeInfoORMUpdateConfig,
): void => {
  const fieldOperators = updateConfig?.fieldOperators;

  if (!fieldOperators) {
    return;
  }

  const { fields = {}, primaryField } = getTypeInfo(service, typeName);

  for (const [fieldName, operator] of Object.entries(fieldOperators)) {
    const field = fields[fieldName];
    const itemValue = item[fieldName];
    const isNumberOperator = Object.values(
      TypeInfoORMUpdateOperators.NUMBER,
    ).includes(
      operator as (typeof TypeInfoORMUpdateOperators.NUMBER)[keyof typeof TypeInfoORMUpdateOperators.NUMBER],
    );

    if (
      !field ||
      fieldName === primaryField ||
      !isNumberOperator ||
      field.array ||
      field.type !== "number" ||
      typeof itemValue !== "number"
    ) {
      const validationResults: TypeInfoValidationResults = {
        typeName,
        valid: false,
        error: getErrorDescriptor(
          TypeInfoORMServiceError.INVALID_UPDATE_OPERATOR,
        ),
        errorMap: {
          [fieldName]: [
            getErrorDescriptor(TypeInfoORMServiceError.INVALID_UPDATE_OPERATOR),
          ],
        },
      };

      throw validationResults;
    }
  }
};

/**
 * @returns Nothing (throws on invalid relationships).
 */
export const validateORMRelationshipItem = (
  service: ORMServiceContext,
  /**
   * Relationship item to validate.
   */
  relationshipItem: ItemRelationshipInfoType,
  /**
   * Relationship fields to omit from validation.
   */
  omitFields: ItemRelationshipInfoKeys[],
) => {
  const validationResults = validateRelationshipItem(
    relationshipItem as BaseItemRelationshipInfo,
    omitFields,
  );

  if (!validationResults.valid) {
    throw validationResults;
  } else {
    const { fromTypeName, fromTypeFieldName } = relationshipItem;
    const {
      fields: { [fromTypeFieldName]: { typeReference = undefined } = {} } = {},
    } = getTypeInfo(service, fromTypeName);
    const relatedTypeInfo = typeReference
      ? getTypeInfo(service, typeReference)
      : undefined;

    if (!relatedTypeInfo) {
      const relationshipValidationResults: TypeInfoValidationResults = {
        typeName: fromTypeName,
        valid: false,
        error: getErrorDescriptor(TypeInfoORMServiceError.INVALID_RELATIONSHIP),
        errorMap: {},
      };

      throw relationshipValidationResults;
    }
  }
};

/** Enforce static TypeInfo restrictions on relationship traversal and mutation. */
export const validateRelationshipOperation = (
  service: ORMServiceContext,
  item: ItemRelationshipInfoType,
  operation: TypeOperation,
): void => {
  const from = getTypeInfo(service, item.fromTypeName),
    field = from.fields?.[item.fromTypeFieldName];
  const target =
    typeof field?.typeReference === "string"
      ? getTypeInfo(service, field.typeReference)
      : undefined;
  if (!target) throw new Error(TypeInfoORMServiceError.INVALID_RELATIONSHIP);
  for (const [name, fields, op, info] of [
    [
      item.fromTypeName,
      [String(from.primaryField), item.fromTypeFieldName],
      operation,
      from,
    ],
    [
      String(field!.typeReference),
      [String(target.primaryField)],
      TypeOperation.READ,
      target,
    ],
  ] as const) {
    const result = validateTypeOperationAllowed(name, [...fields], op, info);
    if (!result.valid) throw result;
  }
};
