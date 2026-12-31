import { relationshipDescriptors } from "./relationshipMaintenance";
import { typeIdentityField } from "../../Indexing/typeIdentity";
import { compareDocId } from "../../Indexing/docId";
import type { DocId } from "../../Indexing/Types";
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

  const relationshipTypes = new Set(
    relationshipDescriptors(service).map(({ fromTypeName }) => fromTypeName),
  );
  for (const typeName of Object.keys(service.config.typeInfoMap).sort()) {
    const typeInfo = getTypeInfo(service, typeName);
    const capabilities = getIndexedFieldCapabilities(service, typeName);
    const structuredFields: string[] = service.config.indexing?.backend
      .valueWriter
      ? [typeIdentityField(typeName)]
      : [];
    const textFields: string[] = [];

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
      !relationshipTypes.has(typeName) &&
      !service.config.indexing?.backend.text
    ) {
      continue;
    }

    descriptors.push({
      typeName,
      primaryField: String(typeInfo.primaryField),
      qualifiedFieldPrefix: qualifyIndexField(typeName, ""),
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
  const types =
    service.config.indexing?.backend.valueWriter && backend.supportsSeek
      ? Object.keys(service.config.typeInfoMap).sort()
      : [];
  const start = types[0]
    ? JSON.stringify({ phase: "identity", typeName: types[0] })
    : undefined;
  const position = options.cursor
    ? (JSON.parse(options.cursor) as
        | { phase: "documents"; cursor?: string }
        | { phase: "identity"; typeName: string; after?: DocId })
    : { phase: "documents" as const };
  if (position.phase === "documents") {
    const page = await backend.documents.list({
      ...options,
      cursor: position.cursor,
    });
    return {
      ...page,
      cursor: page.cursor
        ? JSON.stringify({ phase: "documents", cursor: page.cursor })
        : start,
    };
  }
  if (position.phase !== "identity")
    throw new Error("Invalid structured maintenance position.");
  const typeName = types.find((type) => type >= position.typeName);
  if (!typeName) return { documents: [], evaluatedCount: 0 };
  const nextType = types.find((type) => type > typeName);
  const after = typeName === position.typeName ? position.after : undefined;
  const field = typeIdentityField(typeName);
  const limit = options.limit ?? 100;
  const page = await backend.terms.query(field, "eq", true, {
    limit,
    after: after === undefined ? undefined : { id: after },
  });
  const documents: StructuredDocumentPage["documents"] = [];
  let previous = after;
  for (const docId of page.candidateIds) {
    if (previous !== undefined && compareDocId(previous, docId) >= 0) {
      throw new Error("Non-advancing identity maintenance source.");
    }
    previous = docId;
    const mirror = await backend.documents.get(docId, typeName);
    if (!mirror?.[field])
      documents.push({ typeName, docId, fields: { [field]: true } });
  }
  if (
    page.candidateIds.length > limit ||
    (page.lastEvaluatedKey && !page.candidateIds.length)
  ) {
    throw new Error("Invalid identity maintenance page.");
  }
  return {
    documents,
    evaluatedCount: page.candidateIds.length,
    cursor: page.lastEvaluatedKey
      ? JSON.stringify({ phase: "identity", typeName, after: previous })
      : nextType
        ? JSON.stringify({ phase: "identity", typeName: nextType })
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
