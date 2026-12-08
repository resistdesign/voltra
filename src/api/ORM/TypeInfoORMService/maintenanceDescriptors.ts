import { relationshipDescriptors } from "./relationshipMaintenance";
import {
  typeFromIdentityField,
  typeIdentityField,
} from "../../Indexing/typeIdentity";
/** Internal maintenance descriptors for TypeInfoORMService. */

import { TypeInfoORMServiceError } from "../../../common/TypeInfoORM";
import { LiteralValue } from "../../../common/TypeParsing/TypeInfo";
import { qualifyIndexField } from "../../Indexing/fieldQualification";
import type {
  StructuredDocumentListOptions,
  StructuredDocumentPage,
} from "../../Indexing/structured/SearchStructured";
import type {
  TextIndexDocumentListOptions,
  TextIndexDocumentPage,
} from "../../Indexing/Types";
import { DATA_ITEM_DB_DRIVER_ERRORS } from "../drivers/common";
import type { ORMServiceContext } from "./ServiceContext";
import { getIndexedFieldCapabilities, getTypeInfo } from "./typeInfoUtils";
import type {
  TypeInfoORMIndexMaintenanceTypeDescriptor,
  TypeInfoORMIndexMaintenanceVerification,
} from "./Types";

/**
 * Return all TypeInfo types known to this ORM for index maintenance.
 * @returns Type descriptors derived from current ORM/index configuration.
 */
export const getIndexMaintenanceTypeDescriptors = (
  service: ORMServiceContext,
): TypeInfoORMIndexMaintenanceTypeDescriptor[] => {
  const descriptors: TypeInfoORMIndexMaintenanceTypeDescriptor[] = [];

  for (const typeName of Object.keys(service.config.typeInfoMap).sort()) {
    const typeInfo = getTypeInfo(service, typeName);
    const capabilities = getIndexedFieldCapabilities(service, typeName);
    const structuredFields: string[] = service.config.indexing?.backend
      .valueWriter
      ? [typeIdentityField(typeName)]
      : [];
    const textFields: string[] = [];
    const relations = relationshipDescriptors(service)
      .filter((d) => d.fromTypeName === typeName)
      .map(({ fromTypeName, ...definition }) => definition)
      .sort((a, b) =>
        a.fieldName < b.fieldName ? -1 : a.fieldName > b.fieldName ? 1 : 0,
      );

    for (const [fieldName, capability] of Object.entries(capabilities)) {
      const qualifiedField = qualifyIndexField(
        typeName,
        capability.field ?? fieldName,
      );

      if (capability.exact || capability.membership || capability.range) {
        structuredFields.push(qualifiedField);
      }

      if (capability.text) {
        textFields.push(qualifiedField);
      }
    }

    if (
      structuredFields.length === 0 &&
      textFields.length === 0 &&
      relations.length === 0
    ) {
      continue;
    }

    const sortedCapabilities = Object.entries(capabilities)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([fieldName, capability]) => [
        fieldName,
        {
          field: capability.field ?? fieldName,
          collection: capability.collection === true,
          exact: capability.exact === true,
          membership: capability.membership === true,
          range: capability.range
            ? {
                valueType: capability.range.valueType,
                decimal: capability.range.decimal === true,
              }
            : undefined,
          text: capability.text
            ? Object.entries(capability.text)
                .filter(([, enabled]) => enabled === true)
                .map(([mode]) => mode)
                .sort()
            : undefined,
          optional: capability.optional === true,
        },
      ]);
    const sortedTypeFields = Object.entries(typeInfo.fields ?? {})
      .filter(
        ([fieldName]) =>
          fieldName === String(typeInfo.primaryField) ||
          Object.prototype.hasOwnProperty.call(capabilities, fieldName),
      )
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([fieldName, field]) => [
        fieldName,
        {
          type: field.type,
          typeReference: field.typeReference,
          array: field.array === true,
          readonly: field.readonly === true,
          optional: field.optional === true,
          indexed: field.tags?.indexed,
        },
      ]);

    descriptors.push({
      typeName,
      primaryField: String(typeInfo.primaryField),
      qualifiedFieldPrefix: qualifyIndexField(typeName, ""),
      indexFingerprint: JSON.stringify({
        identityVersion: service.config.indexing?.backend.valueWriter
          ? 1
          : undefined,
        ...(relations.length ? { relationships: relations } : {}),
        primaryField: String(typeInfo.primaryField),
        typeFields: sortedTypeFields,
        indexCapabilities: sortedCapabilities,
      }),
      ...(relations.length ? { relationshipFields: relations } : {}),
      structuredFields: Array.from(new Set(structuredFields)).sort(),
      textFields: Array.from(new Set(textFields)).sort(),
    });
  }

  return descriptors;
};

/**
 * Enumerate bounded structured document mirrors when supported.
 * @param options Paging options.
 * @returns Structured index document page, or undefined when unsupported.
 */
export const listStructuredIndexDocuments = async (
  service: ORMServiceContext,
  options: StructuredDocumentListOptions = {},
): Promise<StructuredDocumentPage | undefined> => {
  const backend = service.config.indexing?.backend.values;
  if (!backend?.documents?.list) return undefined;
  const position = options.cursor
    ? JSON.parse(options.cursor)
    : { phase: "documents" };
  if (position.phase === "documents") {
    const page = await backend.documents.list({
      ...options,
      cursor: position.cursor,
    });
    if (page.cursor || page.documents.length > 0 || !backend.terms.list)
      return {
        ...page,
        cursor: page.cursor
          ? JSON.stringify({ phase: "documents", cursor: page.cursor })
          : backend.terms.list
            ? JSON.stringify({ phase: "terms" })
            : undefined,
      };
    position.phase = "terms";
    position.cursor = undefined;
  }
  if (position.phase !== "terms" || !backend.terms.list)
    throw new Error("Invalid structured maintenance position.");
  const page = await backend.terms.list({
    ...options,
    cursor: position.cursor,
  });
  const documents: StructuredDocumentPage["documents"] = [];
  for (const row of page.items) {
    const typeName = typeFromIdentityField(row.field);
    if (typeName === undefined) continue;
    const mirror = await backend.documents.get(row.docId, typeName);
    if (!mirror?.[row.field])
      documents.push({
        typeName,
        docId: row.docId,
        fields: { [row.field]: true },
      });
  }
  return {
    documents,
    evaluatedCount: page.evaluatedCount ?? page.items.length,
    cursor: page.cursor
      ? JSON.stringify({ phase: "terms", cursor: page.cursor })
      : undefined,
  };
};

/**
 * Enumerate bounded full-text document mirrors when supported.
 * @param options Paging options.
 * @returns Full-text document page, or undefined when unsupported.
 */
export const listTextIndexDocuments = async (
  service: ORMServiceContext,
  options: TextIndexDocumentListOptions = {},
): Promise<TextIndexDocumentPage | undefined> =>
  service.config.indexing?.backend.text?.listDocuments?.(options);

/**
 * Verify canonical item existence for index maintenance.
 *
 * Drivers with a strong-read capability are preferred. Best-effort reads are
 * still useful for diagnostics but must not authorize destructive healing.
 *
 * @param typeName TypeInfo type to verify.
 * @param primaryFieldValue Canonical item identifier.
 * @returns Existence result and the consistency level used.
 */
export const verifyStoredItemForIndexMaintenance = async (
  service: ORMServiceContext,
  typeName: string,
  primaryFieldValue: LiteralValue,
): Promise<TypeInfoORMIndexMaintenanceVerification> => {
  const driver = service.config.getDriver(typeName);
  if (!driver) {
    throw new Error(TypeInfoORMServiceError.INVALID_DRIVER);
  }

  const strongReader = driver.readItemStronglyConsistent;
  const reader = strongReader ?? driver.readItem;
  const consistency = strongReader ? "strong" : "bestEffort";

  try {
    const item = await reader.call(driver, primaryFieldValue as any);
    return { exists: true, consistency, item };
  } catch (error: any) {
    if (error?.message === DATA_ITEM_DB_DRIVER_ERRORS.ITEM_NOT_FOUND) {
      return { exists: false, consistency };
    }

    throw error;
  }
};
