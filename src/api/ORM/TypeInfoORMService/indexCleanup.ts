import { typeIdentityField } from "../../Indexing/typeIdentity";
/** Internal index cleanup for TypeInfoORMService. */

import { TypeInfoORMServiceError } from "../../../common/TypeInfoORM";
import { LiteralValue } from "../../../common/TypeParsing/TypeInfo";
import { normalizeDocId } from "../../Indexing/docId";
import { StructuredIndexVersionMismatchError } from "../../Indexing/structured/StructuredWriter";
import type { ORMServiceContext } from "./ServiceContext";
import type {
  TypeInfoORMOrphanIndexCleanupConfig,
  TypeInfoORMOrphanIndexCleanupResult,
  TypeInfoORMRemovedTypeIndexCleanupConfig,
  TypeInfoORMRemovedTypeIndexCleanupResult,
} from "./Types";
import { buildIndexWriteContext } from "./indexFields";

/**
 * Safely clean orphaned index state for exactly one type+id.
 *
 * The method refuses destructive cleanup without a strongly consistent
 * canonical read. It rechecks canonical state after destructive phases and
 * reindexes a concurrently-created item before returning.
 *
 * @param typeName TypeInfo type being repaired.
 * @param primaryFieldValue Canonical item identifier.
 * @param config Guard data captured during the audit.
 * @returns Guarded cleanup outcome.
 */
export const cleanupOrphanedIndexState = async (
  service: ORMServiceContext,
  typeName: string,
  primaryFieldValue: LiteralValue,
  config: TypeInfoORMOrphanIndexCleanupConfig = {},
): Promise<TypeInfoORMOrphanIndexCleanupResult> => {
  const descriptor = service.api
    .getIndexMaintenanceTypeDescriptors()
    .find((entry) => entry.typeName === typeName);
  if (!descriptor) {
    throw {
      message: TypeInfoORMServiceError.INVALID_TYPE_INFO,
      typeName,
    };
  }

  const verification = await service.api.verifyStoredItemForIndexMaintenance(
    typeName,
    primaryFieldValue,
  );
  if (verification.consistency !== "strong") {
    return {
      status: "strongConsistencyUnavailable",
      cleanupAttempted: false,
      canonicalReindexed: false,
    };
  }

  if (verification.exists) {
    await service.api.reindexStoredItem(typeName, primaryFieldValue);
    return {
      status: "canonicalExists",
      cleanupAttempted: false,
      canonicalReindexed: true,
    };
  }

  const indexing = service.config.indexing;
  if (!indexing) {
    return {
      status: "maintenanceUnsupported",
      cleanupAttempted: false,
      canonicalReindexed: false,
    };
  }

  const structuredWriter = indexing.backend.valueWriter;
  const textMaintenance = indexing.backend.text;
  const hasStructuredCleanup =
    config.structuredVersion !== undefined ||
    !!(await indexing.backend.values.terms.has?.(
      typeIdentityField(typeName),
      "eq",
      true,
      normalizeDocId(primaryFieldValue, descriptor.primaryField),
    ));
  const textFields = Array.from(
    new Set(config.textIndexFields ?? descriptor.textFields),
  );
  if (
    textFields.some(
      (field) => !field.startsWith(descriptor.qualifiedFieldPrefix),
    )
  ) {
    throw new Error(
      "Text index maintenance field does not belong to the requested type.",
    );
  }
  const hasTextCleanup = textFields.length > 0;

  if (
    (hasStructuredCleanup && !structuredWriter) ||
    (hasTextCleanup && !textMaintenance?.removeDocumentIndex)
  ) {
    return {
      status: "maintenanceUnsupported",
      cleanupAttempted: false,
      canonicalReindexed: false,
    };
  }

  const restoreIfCanonicalAppeared = async (): Promise<boolean> => {
    const current = await service.api.verifyStoredItemForIndexMaintenance(
      typeName,
      primaryFieldValue,
    );

    if (current.consistency !== "strong" || !current.exists) {
      return false;
    }

    await service.api.reindexStoredItem(typeName, primaryFieldValue);
    return true;
  };

  let cleanupAttempted = false;

  if (hasStructuredCleanup && structuredWriter) {
    cleanupAttempted = true;
    try {
      await structuredWriter.write(
        normalizeDocId(primaryFieldValue, descriptor.primaryField),
        {},
        {
          ...buildIndexWriteContext(service, typeName),
          deleted: true,
          expectedVersion: config.structuredVersion,
        },
      );
    } catch (error) {
      if (await restoreIfCanonicalAppeared()) {
        return {
          status: "concurrentCanonicalRestored",
          cleanupAttempted: true,
          canonicalReindexed: true,
        };
      }

      if (error instanceof StructuredIndexVersionMismatchError) {
        return {
          status: "indexChanged",
          cleanupAttempted: true,
          canonicalReindexed: false,
        };
      }

      throw error;
    }

    if (await restoreIfCanonicalAppeared()) {
      return {
        status: "concurrentCanonicalRestored",
        cleanupAttempted: true,
        canonicalReindexed: true,
      };
    }
  }

  if (hasTextCleanup && textMaintenance?.removeDocumentIndex) {
    const docId = normalizeDocId(primaryFieldValue, descriptor.primaryField);

    for (const indexField of textFields) {
      cleanupAttempted = true;
      await textMaintenance.removeDocumentIndex(docId, indexField);

      if (await restoreIfCanonicalAppeared()) {
        return {
          status: "concurrentCanonicalRestored",
          cleanupAttempted: true,
          canonicalReindexed: true,
        };
      }
    }
  }

  if (await restoreIfCanonicalAppeared()) {
    return {
      status: "concurrentCanonicalRestored",
      cleanupAttempted,
      canonicalReindexed: true,
    };
  }

  return {
    status: "cleaned",
    cleanupAttempted,
    canonicalReindexed: false,
  };
};

/**
 * Remove one removed-Type index identity after the schema removal has been
 * independently confirmed by Health monitoring.
 *
 * This method never touches canonical data. It only removes index artifacts
 * belonging to the prior type namespace.
 *
 * @param primaryFieldValue Persisted document identity.
 * @param config Prior type descriptor and audited index state.
 */
export const cleanupRemovedTypeIndexState = async (
  service: ORMServiceContext,
  primaryFieldValue: LiteralValue,
  config: TypeInfoORMRemovedTypeIndexCleanupConfig,
): Promise<TypeInfoORMRemovedTypeIndexCleanupResult> => {
  const indexing = service.config.indexing;
  if (!indexing) {
    return {
      status: "maintenanceUnsupported",
      cleanupAttempted: false,
    };
  }

  const { previousDescriptor } = config;
  const docId = normalizeDocId(
    primaryFieldValue,
    previousDescriptor.primaryField,
  );

  if (
    config.structuredVersion !== undefined ||
    (await indexing.backend.values.terms.has?.(
      typeIdentityField(previousDescriptor.typeName),
      "eq",
      true,
      docId,
    ))
  ) {
    const structuredWriter = indexing.backend.valueWriter;
    if (!structuredWriter) {
      return {
        status: "maintenanceUnsupported",
        cleanupAttempted: false,
      };
    }

    try {
      await structuredWriter.write(
        docId,
        {},
        {
          typeName: previousDescriptor.typeName,
          deleted: true,
          expectedVersion: config.structuredVersion,
        },
      );
    } catch (error) {
      if (error instanceof StructuredIndexVersionMismatchError) {
        return {
          status: "indexChanged",
          cleanupAttempted: true,
        };
      }

      throw error;
    }
  }

  const textFields = Array.from(
    new Set(config.textIndexFields ?? previousDescriptor.textFields),
  );
  if (
    textFields.some(
      (field) => !field.startsWith(previousDescriptor.qualifiedFieldPrefix),
    )
  ) {
    throw new Error(
      "Removed-Type text index field does not belong to the prior type namespace.",
    );
  }

  if (textFields.length > 0) {
    const textMaintenance = indexing.backend.text;
    if (!textMaintenance?.removeDocumentIndex) {
      return {
        status: "maintenanceUnsupported",
        cleanupAttempted: config.structuredVersion !== undefined,
      };
    }
    for (const indexField of textFields) {
      await textMaintenance.removeDocumentIndex(docId, indexField);
    }
  }

  return {
    status: "cleaned",
    cleanupAttempted:
      config.structuredVersion !== undefined || textFields.length > 0,
  };
};
