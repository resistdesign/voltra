/** Internal schema reconciliation for TypeInfoORMService. */

import { TypeInfoORMServiceError } from "../../../common/TypeInfoORM";
import { TypeInfoDataItem } from "../../../common/TypeParsing/TypeInfo";
import { normalizeDocId } from "../../Indexing/docId";
import type { ORMServiceContext } from "./ServiceContext";
import type {
  TypeInfoORMReconcileStoredTypeIndexesPageConfig,
  TypeInfoORMReconcileStoredTypeIndexesPageResult,
} from "./Types";
import { getDriverInternal } from "./driverUtils";

/**
 * Reconcile one bounded page of canonical items after an index-relevant
 * TypeInfo schema change.
 *
 * Structured writes replace the persisted structured mirror, which removes
 * fields no longer indexed. Full-text fields removed from the schema are
 * deleted through document-level maintenance before current fields are
 * reindexed.
 *
 * @param typeName Current TypeInfo type.
 * @param config Previous schema descriptor and paging state.
 * @returns Processed count and continuation token.
 */
export const reconcileStoredTypeIndexesPage = async (
  service: ORMServiceContext,
  typeName: string,
  config: TypeInfoORMReconcileStoredTypeIndexesPageConfig = {},
): Promise<TypeInfoORMReconcileStoredTypeIndexesPageResult> => {
  const currentDescriptor = service.api
    .getIndexMaintenanceTypeDescriptors()
    .find((entry) => entry.typeName === typeName);
  if (!currentDescriptor) {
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
  const staleTextFields = (config.previousDescriptor?.textFields ?? []).filter(
    (field) => !currentDescriptor.textFields.includes(field),
  );
  const textMaintenance = service.config.indexing?.backend.text;
  const primaryFieldName = currentDescriptor.primaryField;
  let processedCount = 0;

  for (const item of page.items) {
    const primaryFieldValue = item[primaryFieldName as keyof TypeInfoDataItem];
    if (typeof primaryFieldValue === "undefined") {
      continue;
    }

    const docId = normalizeDocId(primaryFieldValue, primaryFieldName);
    if (staleTextFields.length > 0) {
      if (!textMaintenance?.removeDocumentIndex) {
        throw new Error(
          "Text index schema reconciliation requires document maintenance support.",
        );
      }
      for (const indexField of staleTextFields) {
        await textMaintenance.removeDocumentIndex(docId, indexField);
      }
    }

    await service.api.indexItemIndexes(typeName, item);
    processedCount += 1;
  }

  return {
    processedCount,
    cursor: page.cursor,
  };
};
