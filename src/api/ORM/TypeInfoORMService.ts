import {
  listCanonicalRelationshipSnapshots,
  inspectCanonicalRelationship,
  type CanonicalRelationshipSnapshot,
} from "./TypeInfoORMService/canonicalRelationships";
import { inspectRelationshipRecord } from "./TypeInfoORMService/relationshipMaintenance";
import type { RelationalStorageRecord } from "../Indexing/rel/RelationalIndexBackend";
import type { TypeInfoORMOperationObserver } from "./TypeInfoORMService/Types";
/**
 * @packageDocumentation
 *
 * TypeInfo-driven ORM service. Configure with a type map and a driver resolver,
 * and optionally provide indexing integrations. The constructor validates
 * configuration once, and each call resolves drivers as needed.
 */

import {
  BaseItemRelationshipInfo,
  ItemRelationshipInfo,
} from "../../common/ItemRelationshipInfoTypes";
import {
  ListItemsConfig,
  ListItemsResults,
  ListRelationshipsConfig,
  ListRelatedItemsConfig,
} from "../../common/SearchTypes";
import {
  DeleteRelationshipResults,
  TypeInfoORMAPI,
  TypeInfoORMServiceError,
  TypeInfoORMUpdateConfig,
} from "../../common/TypeInfoORM";
import {
  LiteralValue,
  TypeInfoDataItem,
} from "../../common/TypeParsing/TypeInfo";
import type {
  StructuredDocumentListOptions,
  StructuredDocumentPage,
} from "../Indexing/structured/SearchStructured";
import type {
  TextIndexDocumentListOptions,
  TextIndexDocumentPage,
} from "../Indexing/Types";
import * as crud from "./TypeInfoORMService/crud";
import * as indexCleanup from "./TypeInfoORMService/indexCleanup";
import * as indexInspection from "./TypeInfoORMService/indexInspection";
import * as indexMutations from "./TypeInfoORMService/indexMutations";
import * as maintenanceDescriptors from "./TypeInfoORMService/maintenanceDescriptors";
import * as observability from "./TypeInfoORMService/observability";
import { wrapObservedOperation } from "./TypeInfoORMService/observability";
import * as queries from "./TypeInfoORMService/queries";
import * as relationships from "./TypeInfoORMService/relationships";
import * as schemaReconciliation from "./TypeInfoORMService/schemaReconciliation";
import type { ORMServiceContext } from "./TypeInfoORMService/ServiceContext";
import type {
  TypeInfoORMIndexMaintenanceTypeDescriptor,
  TypeInfoORMIndexMaintenanceVerification,
  TypeInfoORMInspectStoredTypeIndexesPageConfig,
  TypeInfoORMInspectStoredTypeIndexesPageResult,
  TypeInfoORMManualIndexingConfig,
  TypeInfoORMOrphanIndexCleanupConfig,
  TypeInfoORMOrphanIndexCleanupResult,
  TypeInfoORMReconcileStoredTypeIndexesPageConfig,
  TypeInfoORMReconcileStoredTypeIndexesPageResult,
  TypeInfoORMReindexStoredItemConfig,
  TypeInfoORMReindexStoredTypeConfig,
  TypeInfoORMReindexStoredTypeResults,
  TypeInfoORMRemovedTypeIndexCleanupConfig,
  TypeInfoORMRemovedTypeIndexCleanupResult,
  TypeInfoORMReplaceIndexingConfig,
  TypeInfoORMServiceConfig,
  TypeInfoORMStoredItemIndexVerification,
} from "./TypeInfoORMService/Types";

export type * from "./TypeInfoORMService/Types";

export { cleanRelationshipItem } from "./TypeInfoORMService/relationships";

export { getDriverMethodWithModifiedError } from "./TypeInfoORMService/driverUtils";

/** TypeInfo ORM API wrapper; implementation lives in the component utilities. */
export class TypeInfoORMService implements TypeInfoORMAPI {
  private readonly service: ORMServiceContext;
  /** @param config ORM service configuration. */
  constructor(config: TypeInfoORMServiceConfig) {
    this.service = {
      config,
      api: this,
      operationObservers: new Set(),
    };

    if (!config.getDriver) {
      throw new Error(TypeInfoORMServiceError.NO_DRIVERS_SUPPLIED);
    }

    if (!config.getRelationshipDriver && !config.indexing?.relations) {
      throw new Error(TypeInfoORMServiceError.NO_RELATIONSHIP_DRIVERS_SUPPLIED);
    }

    if (config.observability?.onOperation) {
      this.service.operationObservers.add(config.observability.onOperation);
    }

    this.createRelationship = wrapObservedOperation(
      this.service,
      "createRelationship",
      this.createRelationship,
    );
    this.deleteRelationship = wrapObservedOperation(
      this.service,
      "deleteRelationship",
      this.deleteRelationship,
    );
    this.listRelationships = wrapObservedOperation(
      this.service,
      "listRelationships",
      this.listRelationships,
    );
    this.listRelatedItems = wrapObservedOperation(
      this.service,
      "listRelatedItems",
      this.listRelatedItems,
    );
    this.create = wrapObservedOperation(this.service, "create", this.create);
    this.read = wrapObservedOperation(this.service, "read", this.read);
    this.update = wrapObservedOperation(this.service, "update", this.update);
    this.delete = wrapObservedOperation(this.service, "delete", this.delete);
    this.list = wrapObservedOperation(this.service, "list", this.list);
  }

  /**
   * Subscribe to public ORM operation observations.
   *
   * This allows optional systems such as Health to attach to an already
   * configured ORM instance without rebuilding its application configuration.
   *
   * @param observer Observation callback.
   * @returns Function that removes the observer.
   */
  addOperationObserver = (
    observer: TypeInfoORMOperationObserver,
  ): (() => void) => observability.addOperationObserver(this.service, observer);

  /** Bounded relationship-family enumeration for native Health maintenance. */
  listRelationshipIndexRecords = async (options: {
    limit: number;
    cursor?: string;
    previousDescriptors?: TypeInfoORMIndexMaintenanceTypeDescriptor[];
  }): Promise<
    | import("./TypeInfoORMService/Types").TypeInfoORMRelationshipAuditPage
    | undefined
  > => {
    const backend = this.service.config.indexing?.relations?.backend;
    if (!backend)
      return listCanonicalRelationshipSnapshots(this.service, options);
    const page = await backend.listRecords?.(options);
    return page
      ? {
          ...page,
          records: page.records.map((record) => ({
            kind: "native" as const,
            record,
          })),
        }
      : {
          records: [] as { kind: "native"; record: RelationalStorageRecord }[],
          unsupported: true,
        };
  };

  /** Strong relationship inspection/repair for Health; applications protect maintenance entrypoints. */
  inspectRelationshipIndexRecord = (
    entry:
      | CanonicalRelationshipSnapshot
      | { kind: "native"; record: RelationalStorageRecord },
    options: {
      repair?: boolean;
      allowSchemaRepair?: boolean;
      previousDescriptors?: TypeInfoORMIndexMaintenanceTypeDescriptor[];
    } = {},
  ) =>
    entry.kind === "canonical"
      ? inspectCanonicalRelationship(
          this.service,
          entry,
          options.repair === true,
          options.allowSchemaRepair,
          options.previousDescriptors,
        )
      : inspectRelationshipRecord(
          this.service,
          entry.record,
          options.repair,
          options.allowSchemaRepair,
          options.previousDescriptors,
        );

  /** Return all configured collection descriptors, including relationship schema identity. */
  getIndexMaintenanceTypeDescriptors =
    (): TypeInfoORMIndexMaintenanceTypeDescriptor[] =>
      maintenanceDescriptors.getIndexMaintenanceTypeDescriptors(this.service);

  /**
   * Enumerate bounded structured document mirrors when supported.
   * @param options Paging options.
   * @returns Structured index document page, or undefined when unsupported.
   */
  listStructuredIndexDocuments = async (
    options: StructuredDocumentListOptions = {},
  ): Promise<StructuredDocumentPage | undefined> =>
    maintenanceDescriptors.listStructuredIndexDocuments(this.service, options);

  /**
   * Enumerate bounded full-text document mirrors when supported.
   * @param options Paging options.
   * @returns Full-text document page, or undefined when unsupported.
   */
  listTextIndexDocuments = async (
    options: TextIndexDocumentListOptions = {},
  ): Promise<TextIndexDocumentPage | undefined> =>
    maintenanceDescriptors.listTextIndexDocuments(this.service, options);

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
  verifyStoredItemForIndexMaintenance = async (
    typeName: string,
    primaryFieldValue: LiteralValue,
  ): Promise<TypeInfoORMIndexMaintenanceVerification> =>
    maintenanceDescriptors.verifyStoredItemForIndexMaintenance(
      this.service,
      typeName,
      primaryFieldValue,
    );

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
  cleanupOrphanedIndexState = async (
    typeName: string,
    primaryFieldValue: LiteralValue,
    config: TypeInfoORMOrphanIndexCleanupConfig = {},
  ): Promise<TypeInfoORMOrphanIndexCleanupResult> =>
    indexCleanup.cleanupOrphanedIndexState(
      this.service,
      typeName,
      primaryFieldValue,
      config,
    );

  /**
   * Strongly revalidate one canonical item's current index state when the
   * configured driver supports it.
   *
   * @param typeName Current TypeInfo type.
   * @param primaryFieldValue Canonical primary-field value.
   * @returns Canonical existence, consistency level, and current index issues.
   */
  verifyStoredItemIndexesForMaintenance = async (
    typeName: string,
    primaryFieldValue: LiteralValue,
  ): Promise<TypeInfoORMStoredItemIndexVerification> =>
    indexInspection.verifyStoredItemIndexesForMaintenance(
      this.service,
      typeName,
      primaryFieldValue,
    );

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
  inspectStoredTypeIndexesPage = async (
    typeName: string,
    config: TypeInfoORMInspectStoredTypeIndexesPageConfig = {},
  ): Promise<TypeInfoORMInspectStoredTypeIndexesPageResult> =>
    indexInspection.inspectStoredTypeIndexesPage(
      this.service,
      typeName,
      config,
    );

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
  reconcileStoredTypeIndexesPage = async (
    typeName: string,
    config: TypeInfoORMReconcileStoredTypeIndexesPageConfig = {},
  ): Promise<TypeInfoORMReconcileStoredTypeIndexesPageResult> =>
    schemaReconciliation.reconcileStoredTypeIndexesPage(
      this.service,
      typeName,
      config,
    );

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
  cleanupRemovedTypeIndexState = async (
    primaryFieldValue: LiteralValue,
    config: TypeInfoORMRemovedTypeIndexCleanupConfig,
  ): Promise<TypeInfoORMRemovedTypeIndexCleanupResult> =>
    indexCleanup.cleanupRemovedTypeIndexState(
      this.service,
      primaryFieldValue,
      config,
    );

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
  indexItemIndexes = async (
    typeName: string,
    item: Partial<TypeInfoDataItem>,
    config: TypeInfoORMManualIndexingConfig = {},
  ): Promise<void> =>
    indexMutations.indexItemIndexes(this.service, typeName, item, config);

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
  removeItemIndexes = async (
    typeName: string,
    item: Partial<TypeInfoDataItem>,
    config: TypeInfoORMManualIndexingConfig = {},
  ): Promise<void> =>
    indexMutations.removeItemIndexes(this.service, typeName, item, config);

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
  replaceItemIndexes = async (
    typeName: string,
    previousItem: Partial<TypeInfoDataItem>,
    nextItem: Partial<TypeInfoDataItem>,
    config: TypeInfoORMReplaceIndexingConfig = {},
  ): Promise<void> =>
    indexMutations.replaceItemIndexes(
      this.service,
      typeName,
      previousItem,
      nextItem,
      config,
    );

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
  reindexStoredItem = async (
    typeName: string,
    primaryFieldValue: LiteralValue,
    config: TypeInfoORMReindexStoredItemConfig = {},
  ): Promise<boolean> =>
    indexMutations.reindexStoredItem(
      this.service,
      typeName,
      primaryFieldValue,
      config,
    );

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
  reindexStoredType = async (
    typeName: string,
    config: TypeInfoORMReindexStoredTypeConfig = {},
  ): Promise<TypeInfoORMReindexStoredTypeResults> =>
    indexMutations.reindexStoredType(this.service, typeName, config);

  /**
   * Create a new relationship between two items.
   * @param relationshipItem Relationship item to create.
   *
   * @returns True when the relationship was created.
   * */
  createRelationship = async (
    relationshipItem: BaseItemRelationshipInfo,
  ): Promise<boolean> =>
    relationships.createRelationship(this.service, relationshipItem);

  /**
   * Delete a relationship between two items.
   * @param relationshipItem Relationship item to delete.
   *
   * @returns Deletion results including whether items remain.
   * */
  deleteRelationship = async (
    relationshipItem: BaseItemRelationshipInfo,
  ): Promise<DeleteRelationshipResults> =>
    relationships.deleteRelationship(this.service, relationshipItem);

  /**
   * List the relationships for a given item.
   * @param config Relationship list configuration.
   * @returns Relationship items and paging cursor.
   * */
  listRelationships = async (
    config: ListRelationshipsConfig,
  ): Promise<ListItemsResults<ItemRelationshipInfo>> =>
    relationships.listRelationships(this.service, config);

  /**
   * List related items for the relationship origin.
   * @param config Relationship list configuration.
   * @param selectedFields Optional fields to select on related items.
   * @returns Items and cursor for related items.
   */
  listRelatedItems = async (
    config: ListRelatedItemsConfig,
    selectedFields?: (keyof TypeInfoDataItem)[],
  ) => relationships.listRelatedItems(this.service, config, selectedFields);

  /**
   * Create a new item of the given type.
   * @param typeName Type name to create.
   * @param item Item payload to create.
   * @returns Primary field value for the created item.
   * */
  create = async (typeName: string, item: TypeInfoDataItem): Promise<any> =>
    crud.createItem(this.service, typeName, item);

  /**
   * Read an existing item of the given type.
   * @param typeName Type name to read.
   * @param primaryFieldValue Primary field value to fetch.
   * @param selectedFields Optional fields to select.
   * @returns Cleaned item data.
   * */
  read = async (
    typeName: string,
    primaryFieldValue: any,
    selectedFields?: string[],
  ): Promise<Partial<TypeInfoDataItem>> =>
    crud.readItem(this.service, typeName, primaryFieldValue, selectedFields);

  /**
   * Update an existing item of the given type.
   *
   * This update will always act as a **patch**.
   * Explicit `null` values retain the configured driver’s update semantics.
   * Assign values to **all** fields to perform a **replacement**.
   *
   * The `item` **must always** contain its **primary field value**.
   * @param typeName Type name to update.
   * @param item Item payload to update.
   * @param updateConfig Optional per-field operator config.
   * @returns True when the update succeeded.
   * */
  update = async (
    typeName: string,
    item: TypeInfoDataItem,
    updateConfig?: TypeInfoORMUpdateConfig,
  ): Promise<boolean> =>
    crud.updateItem(this.service, typeName, item, updateConfig);

  /**
   * Delete an existing item of the given type.
   * @param typeName Type name to delete.
   * @param primaryFieldValue Primary field value to delete.
   * @returns True when the delete succeeded.
   * */
  delete = async (typeName: string, primaryFieldValue: any): Promise<boolean> =>
    crud.deleteItem(this.service, typeName, primaryFieldValue);

  /**
   * List items of the given type, with the given criteria.
   * @param typeName Type name to list.
   * @param config List configuration and criteria.
   * @param selectedFields Optional fields to select.
   * @returns List results with items and cursor.
   * */
  list = async (
    typeName: string,
    config: ListItemsConfig,
    selectedFields?: (keyof TypeInfoDataItem)[],
  ): Promise<ListItemsResults<Partial<TypeInfoDataItem>>> =>
    queries.list(this.service, typeName, config, selectedFields);
}
