import { typeIdentityField } from "../../Indexing/typeIdentity";
/** Internal index inspection for TypeInfoORMService. */

import { TypeInfoORMServiceError } from "../../../common/TypeInfoORM";
import {
  LiteralValue,
  TypeInfoDataItem,
} from "../../../common/TypeParsing/TypeInfo";
import { normalizeDocId } from "../../Indexing/docId";
import { qualifyIndexField } from "../../Indexing/fieldQualification";
import { tokenize } from "../../Indexing/tokenize";
import type { ORMServiceContext } from "./ServiceContext";
import type {
  TypeInfoORMInspectStoredTypeIndexesPageConfig,
  TypeInfoORMInspectStoredTypeIndexesPageResult,
  TypeInfoORMStoredItemIndexInspection,
  TypeInfoORMStoredItemIndexIssue,
  TypeInfoORMStoredItemIndexVerification,
} from "./Types";
import { getDriverInternal } from "./driverUtils";
import { buildIndexValueFields } from "./indexFields";
import { getIndexedFieldCapabilities } from "./typeInfoUtils";

export const stableIndexMaintenanceValue = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(stableIndexMaintenanceValue);
  }
  if (typeof value !== "object" || value === null) {
    return value;
  }

  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, entry]) => [key, stableIndexMaintenanceValue(entry)]),
  );
};

export const indexMaintenanceValuesEqual = (
  left: unknown,
  right: unknown,
): boolean =>
  JSON.stringify(stableIndexMaintenanceValue(left)) ===
  JSON.stringify(stableIndexMaintenanceValue(right));

export const inspectStoredItemIndexState = async (
  service: ORMServiceContext,
  typeName: string,
  item: Partial<TypeInfoDataItem>,
): Promise<{
  issues: TypeInfoORMStoredItemIndexIssue[];
  unsupportedCapabilities: Array<"structured" | "text">;
}> => {
  const descriptor = service.api
    .getIndexMaintenanceTypeDescriptors()
    .find((entry) => entry.typeName === typeName);
  if (!descriptor) {
    throw {
      message: TypeInfoORMServiceError.INVALID_TYPE_INFO,
      typeName,
    };
  }

  const primaryFieldName = descriptor.primaryField;
  const primaryFieldValue = item[primaryFieldName as keyof TypeInfoDataItem];
  if (
    typeof primaryFieldValue === "undefined" ||
    Array.isArray(primaryFieldValue)
  ) {
    return {
      issues: [],
      unsupportedCapabilities: [],
    };
  }

  const docId = normalizeDocId(primaryFieldValue, primaryFieldName);
  const issues: TypeInfoORMStoredItemIndexIssue[] = [];
  const unsupportedCapabilities = new Set<"structured" | "text">();
  const documents = service.config.indexing?.backend.values.documents;
  const textMaintenance = service.config.indexing?.backend.text;
  const capabilities = getIndexedFieldCapabilities(service, typeName);
  const expectedStructured = buildIndexValueFields(service, typeName, item);
  const expectedStructuredCount = Object.keys(expectedStructured).length;
  const terms = service.config.indexing?.backend.values.terms;
  if (descriptor.structuredFields.includes(typeIdentityField(typeName))) {
    if (!terms?.has) unsupportedCapabilities.add("structured");
    else if (!(await terms.has(typeIdentityField(typeName), "eq", true, docId)))
      if (!issues.some((issue) => issue.kind === "structuredMissing"))
        issues.push({ kind: "structuredMissing" });
  }

  if (descriptor.structuredFields.length > 0) {
    if (!documents?.get) {
      unsupportedCapabilities.add("structured");
    } else {
      const actualStructured = await documents.get(docId, typeName);
      if (
        expectedStructuredCount > 0 &&
        typeof actualStructured === "undefined"
      ) {
        if (!issues.some((issue) => issue.kind === "structuredMissing"))
          issues.push({ kind: "structuredMissing" });
      } else if (
        actualStructured &&
        !indexMaintenanceValuesEqual(expectedStructured, actualStructured)
      ) {
        issues.push({ kind: "structuredMismatch" });
      } else if (
        expectedStructuredCount === 0 &&
        actualStructured &&
        Object.keys(actualStructured).length > 0
      ) {
        issues.push({ kind: "structuredMismatch" });
      }
    }
  }

  const textFields = Object.entries(capabilities).filter(
    ([, capability]) => !!capability.text,
  );
  if (textFields.length > 0) {
    if (!textMaintenance?.readDocumentIndex) {
      unsupportedCapabilities.add("text");
    } else {
      for (const [fieldName, capability] of textFields) {
        const qualifiedField = qualifyIndexField(
          typeName,
          capability.field ?? fieldName,
        );
        const rawValue = item[fieldName as keyof TypeInfoDataItem];
        const expectedText = tokenize(
          rawValue === null || typeof rawValue === "undefined"
            ? ""
            : String(rawValue),
        ).normalized;
        const actualText = await textMaintenance.readDocumentIndex(
          docId,
          qualifiedField,
        );

        if (expectedText && typeof actualText === "undefined") {
          issues.push({
            kind: "textMissing",
            indexField: qualifiedField,
          });
        } else if ((actualText ?? "") !== expectedText) {
          issues.push({
            kind: "textMismatch",
            indexField: qualifiedField,
          });
        }
      }
    }
  }

  return {
    issues,
    unsupportedCapabilities: Array.from(unsupportedCapabilities).sort(),
  };
};

/**
 * Strongly revalidate one canonical item's current index state when the
 * configured driver supports it.
 *
 * @param typeName Current TypeInfo type.
 * @param primaryFieldValue Canonical primary-field value.
 * @returns Canonical existence, consistency level, and current index issues.
 */
export const verifyStoredItemIndexesForMaintenance = async (
  service: ORMServiceContext,
  typeName: string,
  primaryFieldValue: LiteralValue,
): Promise<TypeInfoORMStoredItemIndexVerification> => {
  const verification = await service.api.verifyStoredItemForIndexMaintenance(
    typeName,
    primaryFieldValue,
  );

  if (!verification.exists || !verification.item) {
    return {
      exists: false,
      consistency: verification.consistency,
      issues: [],
      unsupportedCapabilities: [],
    };
  }

  const inspection = await inspectStoredItemIndexState(
    service,
    typeName,
    verification.item,
  );

  return {
    exists: true,
    consistency: verification.consistency,
    item: verification.item,
    issues: inspection.issues,
    unsupportedCapabilities: inspection.unsupportedCapabilities,
  };
};

/**
 * Inspect one bounded page of canonical items against current index mirrors.
 *
 * This catches the inverse of orphaned indexes: canonical items whose current
 * structured or text index state is missing or stale. Inspection is
 * non-destructive. Health callers should strongly revalidate an unhealthy
 * item through {@link verifyStoredItemIndexesForMaintenance} before applying
 * repair.
 *
 * @param typeName Current TypeInfo type.
 * @param config Paging options.
 * @returns Bounded inspection results and continuation state.
 */
export const inspectStoredTypeIndexesPage = async (
  service: ORMServiceContext,
  typeName: string,
  config: TypeInfoORMInspectStoredTypeIndexesPageConfig = {},
): Promise<TypeInfoORMInspectStoredTypeIndexesPageResult> => {
  const descriptor = service.api
    .getIndexMaintenanceTypeDescriptors()
    .find((entry) => entry.typeName === typeName);
  if (!descriptor) {
    throw {
      message: TypeInfoORMServiceError.INVALID_TYPE_INFO,
      typeName,
    };
  }

  const driver = getDriverInternal(service, typeName);
  const page = await driver.listItems({
    itemsPerPage: Math.max(1, config.itemsPerPage ?? 100),
    cursor: config.cursor,
  });
  const unsupportedCapabilities = new Set<"structured" | "text">();
  const unhealthyItems: TypeInfoORMStoredItemIndexInspection[] = [];
  const primaryFieldName = descriptor.primaryField;

  for (const item of page.items) {
    const primaryFieldValue = item[primaryFieldName as keyof TypeInfoDataItem];
    if (
      typeof primaryFieldValue === "undefined" ||
      Array.isArray(primaryFieldValue)
    ) {
      continue;
    }

    const inspection = await inspectStoredItemIndexState(
      service,
      typeName,
      item,
    );
    for (const capability of inspection.unsupportedCapabilities) {
      unsupportedCapabilities.add(capability);
    }

    if (inspection.issues.length > 0) {
      unhealthyItems.push({
        primaryFieldValue,
        issues: inspection.issues,
      });
    }
  }

  return {
    processedCount: page.items.length,
    unhealthyItems,
    unsupportedCapabilities: Array.from(unsupportedCapabilities).sort(),
    cursor: page.cursor,
  };
};
