/** Internal index mutations for TypeInfoORMService. */

import {
  LiteralValue,
  TypeInfoDataItem,
} from "../../../common/TypeParsing/TypeInfo";
import {
  indexDocument,
  removeDocument,
  replaceFullTextDocument as replaceFullTextDocumentIndex,
} from "../../Indexing/API";
import { normalizeDocId } from "../../Indexing/docId";
import { qualifyIndexField } from "../../Indexing/fieldQualification";
import type { ORMServiceContext } from "./ServiceContext";
import type {
  TypeInfoORMManualIndexingConfig,
  TypeInfoORMReindexStoredItemConfig,
  TypeInfoORMReindexStoredTypeConfig,
  TypeInfoORMReindexStoredTypeResults,
  TypeInfoORMReplaceIndexingConfig,
} from "./Types";
import { getDriverInternal } from "./driverUtils";
import {
  buildIndexValueFields,
  buildIndexWriteContext,
  getIndexedItemSnapshot,
} from "./indexFields";
import { emitIndexWrite } from "./observability";
import {
  getIndexedFieldCapabilities,
  getTypeInfo,
  resolveIndexFields,
} from "./typeInfoUtils";

/**
 * @returns Promise resolved once indexing is complete.
 */
export const mutateItemIndexPlan = async (
  service: ORMServiceContext,
  typeName: string,
  action:
    | { type: "index"; next: Partial<TypeInfoDataItem>; fields?: string[] }
    | {
        type: "remove";
        previous: Partial<TypeInfoDataItem>;
        fields?: string[];
      }
    | {
        type: "replace";
        previous: Partial<TypeInfoDataItem>;
        next: Partial<TypeInfoDataItem>;
        previousFields?: string[];
        nextFields?: string[];
        repairArtifacts?: boolean;
      },
): Promise<void> => {
  const indexing = service.config.indexing;
  if (!indexing) return;
  const { primaryField } = getTypeInfo(service, typeName);
  const primaryFieldName = String(primaryField);
  const previous = action.type === "index" ? undefined : action.previous;
  const next = action.type === "remove" ? undefined : action.next;
  const identity = next ?? previous;
  const docId = normalizeDocId(
    identity?.[primaryFieldName as keyof TypeInfoDataItem],
    primaryFieldName,
  );
  const capabilities = getIndexedFieldCapabilities(service, typeName);
  const previousFields = resolveIndexFields(
    service,
    typeName,
    action.type === "replace" ? action.previousFields : action.fields,
  );
  const nextFields = resolveIndexFields(
    service,
    typeName,
    action.type === "replace" ? action.nextFields : action.fields,
  );
  const textBackend = indexing.backend.text;
  const textOperations: Promise<void>[] = [];

  if (textBackend) {
    const previousText = previousFields.filter(
      (field) =>
        capabilities[field]?.text ||
        (action.type === "replace" &&
          action.previousFields?.includes(field) &&
          !capabilities[field]),
    );
    const nextText = nextFields.filter((field) => capabilities[field]?.text);
    const sameTextFields =
      JSON.stringify(previousText) === JSON.stringify(nextText);

    if (previous && next && sameTextFields) {
      for (const field of nextText) {
        const indexFieldQualified = qualifyIndexField(
          typeName,
          capabilities[field]?.field ?? field,
        );
        textOperations.push(
          (async () => {
            if (
              action.type === "replace" &&
              action.repairArtifacts &&
              textBackend.reconcileDocumentArtifacts
            ) {
              const value = next[field];
              const result = await textBackend.reconcileDocumentArtifacts(
                docId,
                indexFieldQualified,
                value == null ? "" : String(value),
                true,
              );
              if (result !== undefined) return;
            }
            await replaceFullTextDocumentIndex({
              backend: textBackend,
              previousDocument: previous,
              nextDocument: next,
              primaryField: primaryFieldName,
              indexField: field,
              indexFieldQualified,
            });
          })(),
        );
      }
    } else {
      if (previous) {
        for (const field of previousText) {
          textOperations.push(
            removeDocument({
              backend: textBackend,
              document: previous,
              primaryField: primaryFieldName,
              indexField: field,
              indexFieldQualified: qualifyIndexField(
                typeName,
                capabilities[field]?.field ?? field,
              ),
            }),
          );
        }
      }
      if (next) {
        for (const field of nextText) {
          textOperations.push(
            indexDocument({
              backend: textBackend,
              document: next,
              primaryField: primaryFieldName,
              indexField: field,
              indexFieldQualified: qualifyIndexField(
                typeName,
                capabilities[field]?.field ?? field,
              ),
            }),
          );
        }
      }
    }
  }

  if (indexing.backend.valueWriter) {
    textOperations.push(
      indexing.backend.valueWriter.write(
        docId,
        next ? buildIndexValueFields(service, typeName, next) : {},
        {
          ...buildIndexWriteContext(service, typeName),
          ...(next ? {} : { deleted: true }),
        },
      ),
    );
  }
  emitIndexWrite(
    service,
    typeName,
    String(docId),
    next ? "upsert" : "remove",
    nextFields.length,
  );
  await Promise.all(textOperations);
};

/**
 * Write the provided item snapshot into the configured indexes.
 *
 * Use this when data was created or modified outside `TypeInfoORMService`.
 *
 * @param typeName Type name for the indexed item.
 * @param item Item snapshot to index.
 * @param config Optional field overrides.
 * @returns Promise resolved when manual indexing completes.
 */
export const indexItemIndexes = async (
  service: ORMServiceContext,
  typeName: string,
  item: Partial<TypeInfoDataItem>,
  config: TypeInfoORMManualIndexingConfig = {},
): Promise<void> => {
  const indexedItem = getIndexedItemSnapshot(service, typeName, item);

  const operation = async () => {
    await mutateItemIndexPlan(service, typeName, {
      type: "index",
      next: indexedItem,
      fields: config.indexFields,
    });
  };
  const coordinator = service.config.indexing?.mutationCoordinator;
  await (coordinator ? coordinator.run(operation) : operation());
};

/**
 * Remove the provided item snapshot from the configured indexes.
 *
 * Use this when data was deleted outside `TypeInfoORMService`.
 *
 * @param typeName Type name for the indexed item.
 * @param item Item snapshot to remove from the indexes.
 * @param config Optional field overrides.
 * @returns Promise resolved when index cleanup completes.
 */
export const removeItemIndexes = async (
  service: ORMServiceContext,
  typeName: string,
  item: Partial<TypeInfoDataItem>,
  config: TypeInfoORMManualIndexingConfig = {},
): Promise<void> => {
  const indexedItem = getIndexedItemSnapshot(service, typeName, item);

  const operation = async () => {
    await mutateItemIndexPlan(service, typeName, {
      type: "remove",
      previous: indexedItem,
      fields: config.indexFields,
    });
  };
  const coordinator = service.config.indexing?.mutationCoordinator;
  await (coordinator ? coordinator.run(operation) : operation());
};

/**
 * Replace one indexed item snapshot with another.
 *
 * Use this when an existing stored item changed outside `TypeInfoORMService`
 * or when a schema/config change requires removing old indexed fields and
 * indexing a new field set.
 *
 * @param typeName Type name for the indexed item.
 * @param previousItem Previous item snapshot to remove.
 * @param nextItem Next item snapshot to index.
 * @param config Optional previous/next field overrides.
 * @returns Promise resolved when replacement indexing completes.
 */
export const replaceItemIndexes = async (
  service: ORMServiceContext,
  typeName: string,
  previousItem: Partial<TypeInfoDataItem>,
  nextItem: Partial<TypeInfoDataItem>,
  config: TypeInfoORMReplaceIndexingConfig = {},
): Promise<void> => {
  const previousIndexedItem = getIndexedItemSnapshot(
    service,
    typeName,
    previousItem,
  );
  const nextIndexedItem = getIndexedItemSnapshot(service, typeName, nextItem);

  const operation = async () => {
    await mutateItemIndexPlan(service, typeName, {
      type: "replace",
      previous: previousIndexedItem,
      next: nextIndexedItem,
      previousFields: config.previousIndexFields,
      nextFields: config.nextIndexFields,
      repairArtifacts: config.repairArtifacts,
    });
  };
  const coordinator = service.config.indexing?.mutationCoordinator;
  await (coordinator ? coordinator.run(operation) : operation());
};

/**
 * Reindex the current stored item using the configured driver.
 *
 * When no previous snapshot is supplied, the current stored item is used for
 * both removal and indexing to refresh existing postings without duplication.
 * Supply `previousItem` when an out-of-band update changed indexed field
 * values, otherwise stale index entries cannot be removed safely.
 *
 * @param typeName Type name to reindex.
 * @param primaryFieldValue Primary field value for the stored item.
 * @param config Optional previous snapshot and indexed field overrides.
 * @returns True when reindexing completed.
 */
export const reindexStoredItem = async (
  service: ORMServiceContext,
  typeName: string,
  primaryFieldValue: LiteralValue,
  config: TypeInfoORMReindexStoredItemConfig = {},
): Promise<boolean> => {
  const driver = getDriverInternal(service, typeName);
  const reader = driver.readItemStronglyConsistent ?? driver.readItem;
  const currentItem = await reader.call(driver, primaryFieldValue as any);
  const previousItem = config.previousItem ?? currentItem;

  await service.api.replaceItemIndexes(typeName, previousItem, currentItem, {
    previousIndexFields: config.previousIndexFields,
    nextIndexFields: config.nextIndexFields,
    repairArtifacts: config.repairArtifacts,
  });

  return true;
};

/**
 * Reindex all currently stored items for a type.
 *
 * This is intended for maintenance passes after out-of-band writes or
 * schema/index configuration changes. Deleted items still require explicit
 * cleanup via {@link removeItemIndexes}, because index removal needs a prior
 * snapshot of indexed field values. For out-of-band updates
 * that changed indexed values, provide `previousItemsByPrimaryField`.
 *
 * @param typeName Type name to reindex.
 * @param config Paging, previous snapshots, and indexed field overrides.
 * @returns Count of processed stored items.
 */
export const reindexStoredType = async (
  service: ORMServiceContext,
  typeName: string,
  config: TypeInfoORMReindexStoredTypeConfig = {},
): Promise<TypeInfoORMReindexStoredTypeResults> => {
  const driver = getDriverInternal(service, typeName);
  const primaryFieldName = String(getTypeInfo(service, typeName).primaryField);
  const itemsPerPage = config.itemsPerPage ?? 100;
  let processedCount = 0;
  let cursor: string | undefined;

  do {
    const page = await driver.listItems({ itemsPerPage, cursor });

    for (const item of page.items) {
      const primaryFieldValue =
        item[primaryFieldName as keyof TypeInfoDataItem];

      if (typeof primaryFieldValue === "undefined") {
        continue;
      }

      const previousItem =
        config.previousItemsByPrimaryField?.[String(primaryFieldValue)] ?? item;

      try {
        await reindexStoredItem(
          service,
          typeName,
          primaryFieldValue as LiteralValue,
          {
            previousItem,
            previousIndexFields: config.previousIndexFields,
            nextIndexFields: config.nextIndexFields,
          },
        );
        processedCount += 1;
      } catch (error: any) {
        if (error?.message !== "ITEM_NOT_FOUND") throw error;
      }
    }

    cursor = page.cursor;
  } while (cursor);

  return { processedCount };
};
