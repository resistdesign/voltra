/** Public TypeInfoORMService configuration, observability and maintenance contracts. */

import { ItemRelationshipOriginatingItemInfo } from "../../../common/ItemRelationshipInfoTypes";
import {
  LiteralValue,
  TypeInfoDataItem,
  TypeInfoMap,
} from "../../../common/TypeParsing/TypeInfo";
import { CustomTypeInfoFieldValidatorMap } from "../../../common/TypeParsing/Validation";
import { DACRole } from "../../DataAccessControl";
import type { IndexMutationScope } from "../../Indexing/Types";
import {
  type IndexBackend,
  type IndexedFieldsByType,
  type IndexSearchDiagnostics,
  type IndexSearchLimits,
} from "../../Indexing/query";
import type { RelationalBackend } from "../../Indexing/rel/Types";
import type { StructuredStringTokenizerConfig } from "../../Indexing/structured/StructuredStringLike";
import { DataItemDBDriver, ItemRelationshipDBDriver } from "../drivers";

/**
 * The configuration for the TypeInfoORMService DAC features.
 * */
export type TypeInfoORMDACConfig = {
  /**
   * DAC path prefix for item resources.
   *
   * This prefix is prepended to canonical item paths before evaluating
   * DAC constraints.
   */
  itemResourcePathPrefix: LiteralValue[];
  /**
   * DAC path prefix for relationship resources.
   *
   * This prefix is prepended to canonical relationship paths before
   * evaluating DAC constraints.
   */
  relationshipResourcePathPrefix: LiteralValue[];
  /**
   * Optional resolver for owner/tenant prefix applied to item resource paths.
   *
   * When present, the returned prefix is inserted after
   * `itemResourcePathPrefix` and before the canonical item path segments.
   *
   * Relationship create/delete operations also use this prefix to validate
   * endpoint ownership for both the `from` and `to` items.
   */
  getOwnerPrefix?: (
    typeName: string,
    primaryFieldValue: LiteralValue,
  ) => Promise<LiteralValue[] | undefined>;
  /**
   * Lookup helper used to resolve roles by id.
   */
  getDACRoleById: (id: string) => Promise<DACRole>;
};

/**
 * Configuration for TypeInfoORM indexing integrations.
 */
export type TypeInfoORMIndexingConfig = {
  /** Shared scope that combines compatible derived writes across backends. */
  mutationCoordinator?: IndexMutationScope;
  /** Singular logical backend composed from specialized physical capabilities. */
  backend: IndexBackend;
  /** TypeInfo-derived source of truth for planning and mutation. */
  fieldsByType?: IndexedFieldsByType;
  /** Shared text/value tokenizer behavior participating in cursor identity. */
  tokenizer?: Partial<StructuredStringTokenizerConfig>;
  /** Permit canonical scan fallback for genuinely unindexable criteria. */
  allowFullScanFallback?: boolean;
  /**
   * Relationship indexing configuration.
   */
  relations?: {
    /**
     * Backend used for relationship indexing.
     */
    backend: RelationalBackend;
    /**
     * Resolver for relation name from type/field.
     */
    relationNameFor: (
      fromTypeName: string,
      fromTypeFieldName: string,
    ) => string;
    /**
     * Optional encoder for entity ids.
     */
    encodeEntityId?: (typeName: string, primaryFieldValue: string) => string;
    /**
     * Optional decoder for entity ids.
     */
    decodeEntityId?: (typeName: string, entityId: string) => string;
  };
  /**
   * Optional search limits for indexing queries.
   */
  limits?: Partial<IndexSearchLimits>;
  /**
   * Optional observability hooks for indexing/routing diagnostics.
   */
  observability?: {
    /**
     * Called when list routing chooses a query execution path.
     */
    onListRoutingDecision?: (event: {
      typeName: string;
      path: "indexed" | "fullScanCompare" | "canonicalDriverList";
      reason:
        | "indexedExpression"
        | "noCriteria"
        | "criteriaWithoutIndexedPath"
        | "indexedPathFailedOrUnsupported";
      criteriaCount: number;
      plan?: IndexSearchDiagnostics;
    }) => void;
    /**
     * Called when unified indexing writes/removes document entries.
     */
    onIndexWrite?: (event: {
      typeName: string;
      docId: string;
      action: "upsert" | "remove";
      fieldCount: number;
    }) => void;
  };
};

/**
 * Public TypeInfoORM operations exposed to lightweight observability hooks.
 */
export type TypeInfoORMOperationName =
  | "createRelationship"
  | "deleteRelationship"
  | "listRelationships"
  | "listRelatedItems"
  | "create"
  | "read"
  | "update"
  | "delete"
  | "list";

/**
 * Timing/result metadata emitted after one public TypeInfoORM operation.
 *
 * Payload values intentionally exclude item contents, criteria values, and DAC
 * context so health instrumentation does not accidentally persist application
 * data or authorization material.
 */
export type TypeInfoORMOperationObservation = {
  /** Public ORM operation that completed or failed. */
  operation: TypeInfoORMOperationName;
  /** Associated TypeInfo type when it can be determined from the call. */
  typeName?: string;
  /** Millisecond timestamp when the operation began. */
  startedAt: number;
  /** Total operation duration in milliseconds. */
  durationMs: number;
  /** Whether the operation completed successfully. */
  success: boolean;
  /** Number of returned items for list-style results, when available. */
  resultCount?: number;
  /**
   * Non-sensitive stable query-shape fingerprint for list operations.
   *
   * Criterion values, cursors, DAC context, and item contents are excluded.
   */
  queryFingerprint?: string;
};

/** Callback for receiving TypeInfoORM operation observations. */
export type TypeInfoORMOperationObserver = (
  event: TypeInfoORMOperationObservation,
) => void | Promise<void>;

/**
 * Type-level metadata exposed to Health and maintenance tooling.
 */
export type TypeInfoORMIndexMaintenanceTypeDescriptor = {
  /** TypeInfo type name. */
  typeName: string;
  /** Primary field used by the canonical data driver. */
  primaryField: string;
  /** Prefix shared by every persisted qualified index field for this type. */
  qualifiedFieldPrefix: string;
  /** Deterministic identity for the current index-relevant TypeInfo schema. */
  indexFingerprint: string;
  /** Current structured exact/membership/range fields for this type. */
  structuredFields: string[];
  /** Current full-text fields for this type. */
  textFields: string[];
};

/** One current canonical/index mismatch found by maintenance inspection. */
export type TypeInfoORMStoredItemIndexIssue = {
  /** Mismatch category. */
  kind:
    | "structuredMissing"
    | "structuredMismatch"
    | "textMissing"
    | "textMismatch";
  /** Persisted qualified field when the issue is field-specific. */
  indexField?: string;
};

/** One canonical item whose current index state requires reconciliation. */
export type TypeInfoORMStoredItemIndexInspection = {
  /** Canonical primary-field value. */
  primaryFieldValue: LiteralValue;
  /** Detected current-schema index issues. */
  issues: TypeInfoORMStoredItemIndexIssue[];
};

/** Strong/best-effort verification of one canonical item's current indexes. */
export type TypeInfoORMStoredItemIndexVerification = {
  /** Whether the canonical item exists. */
  exists: boolean;
  /** Read consistency used for canonical verification. */
  consistency: "strong" | "bestEffort";
  /** Detected current-schema index issues. */
  issues: TypeInfoORMStoredItemIndexIssue[];
  /** Backend capabilities unavailable for complete inspection. */
  unsupportedCapabilities: Array<"structured" | "text">;
  /** Canonical item snapshot when it exists. */
  item?: Partial<TypeInfoDataItem>;
};

/** Options for one bounded current-schema index verification page. */
export type TypeInfoORMInspectStoredTypeIndexesPageConfig = {
  /** Maximum canonical items to inspect in this page. */
  itemsPerPage?: number;
  /** Opaque canonical-driver continuation token. */
  cursor?: string;
};

/** Result of one bounded current-schema index verification page. */
export type TypeInfoORMInspectStoredTypeIndexesPageResult = {
  /** Canonical items inspected in this page. */
  processedCount: number;
  /** Canonical items whose current index state is missing or mismatched. */
  unhealthyItems: TypeInfoORMStoredItemIndexInspection[];
  /** Backend capabilities unavailable for complete inspection. */
  unsupportedCapabilities: Array<"structured" | "text">;
  /** Opaque continuation token when more canonical items remain. */
  cursor?: string;
};

/** Options for one bounded TypeInfo index-schema reconciliation page. */
export type TypeInfoORMReconcileStoredTypeIndexesPageConfig = {
  /** Prior descriptor captured before the schema changed. */
  previousDescriptor?: TypeInfoORMIndexMaintenanceTypeDescriptor;
  /** Maximum canonical items to reconcile in this page. */
  itemsPerPage?: number;
  /** Opaque canonical-driver continuation token. */
  cursor?: string;
};

/** Result of one bounded TypeInfo index-schema reconciliation page. */
export type TypeInfoORMReconcileStoredTypeIndexesPageResult = {
  /** Canonical items reconciled in this page. */
  processedCount: number;
  /** Opaque continuation token when more canonical items remain. */
  cursor?: string;
};

/** Options for removed-Type index cleanup. */
export type TypeInfoORMRemovedTypeIndexCleanupConfig = {
  /** Prior TypeInfo descriptor for the removed type. */
  previousDescriptor: TypeInfoORMIndexMaintenanceTypeDescriptor;
  /** Audited structured mirror version, when cleaning structured state. */
  structuredVersion?: number;
  /** Persisted text fields observed for this id. */
  textIndexFields?: string[];
};

/** Result of one removed-Type index cleanup attempt. */
export type TypeInfoORMRemovedTypeIndexCleanupResult = {
  /** Outcome of the guarded index-only cleanup. */
  status: "cleaned" | "indexChanged" | "maintenanceUnsupported";
  /** Whether any index mutation was attempted. */
  cleanupAttempted: boolean;
};

/**
 * Result of a canonical-item maintenance verification read.
 */
export type TypeInfoORMIndexMaintenanceVerification = {
  /** Whether the canonical item exists. */
  exists: boolean;
  /** Read consistency used for the verification. */
  consistency: "strong" | "bestEffort";
  /** Canonical item when it exists. */
  item?: Partial<TypeInfoDataItem>;
};

/**
 * Options for safe orphan index cleanup.
 */
export type TypeInfoORMOrphanIndexCleanupConfig = {
  /**
   * Structured document mirror version observed by the auditing caller.
   *
   * When supplied, structured cleanup is compare-and-swap guarded against
   * index writes that happen after the audit.
   */
  structuredVersion?: number;
  /**
   * Persisted full-text fields observed by the audit.
   *
   * This supports cleanup of fields removed from the current TypeInfo schema.
   * Every supplied field must still belong to the requested type namespace.
   */
  textIndexFields?: string[];
};

/**
 * Result of one type+id orphan cleanup attempt.
 */
export type TypeInfoORMOrphanIndexCleanupResult = {
  /** Outcome of the guarded cleanup attempt. */
  status:
    | "cleaned"
    | "canonicalExists"
    | "concurrentCanonicalRestored"
    | "indexChanged"
    | "strongConsistencyUnavailable"
    | "maintenanceUnsupported";
  /** Whether any index cleanup write was attempted. */
  cleanupAttempted: boolean;
  /** Whether current canonical state was reindexed during race recovery. */
  canonicalReindexed: boolean;
};

/**
 * Optional field overrides for manual indexing maintenance operations.
 */
export type TypeInfoORMManualIndexingConfig = {
  /**
   * Explicit field name(s) to target instead of configured capabilities.
   *
   * Supply the previous field set when cleaning up after a schema/config change.
   */
  indexFields?: string[];
};

/**
 * Optional field overrides for manual index replacement/reindex operations.
 */
export type TypeInfoORMReplaceIndexingConfig = {
  /**
   * Indexed field name(s) to remove from the previous snapshot.
   */
  previousIndexFields?: string[];
  /**
   * Indexed field name(s) to add for the next snapshot.
   */
  nextIndexFields?: string[];
};

/**
 * Options for reindexing a stored item from the backing driver.
 */
export type TypeInfoORMReindexStoredItemConfig =
  TypeInfoORMReplaceIndexingConfig & {
    /**
     * Optional previous snapshot to remove before indexing the current stored item.
     */
    previousItem?: Partial<TypeInfoDataItem>;
  };

/**
 * Options for reindexing all currently stored items of a type.
 */
export type TypeInfoORMReindexStoredTypeConfig =
  TypeInfoORMReplaceIndexingConfig & {
    /**
     * Maximum number of items to load per driver page.
     */
    itemsPerPage?: number;
    /**
     * Optional previous snapshots keyed by primary field value.
     *
     * Use this when a schema/config change requires cleanup of previously indexed
     * fields before the current item is reindexed.
     */
    previousItemsByPrimaryField?: Record<string, Partial<TypeInfoDataItem>>;
  };

/**
 * Results from reindexing all currently stored items of a type.
 */
export type TypeInfoORMReindexStoredTypeResults = {
  /**
   * Number of stored items that were reindexed.
   */
  processedCount: number;
};

/**
 * The basis for the configuration for the TypeInfoORMService.
 * */
export type BaseTypeInfoORMServiceConfig = {
  /** Stable server-only secret (32+ UTF-8 bytes) for authenticated opaque query cursors. */
  cursorSecret?: string;
  /**
   * Type info map used to validate and shape items.
   */
  typeInfoMap: TypeInfoMap;
  /**
   * Driver resolver for item types.
   */
  getDriver: (typeName: string) => DataItemDBDriver<any, any>;
  /**
   * Optional relationship driver resolver.
   */
  getRelationshipDriver?: (
    typeName: string,
    fieldName: string,
  ) => ItemRelationshipDBDriver;
  /**
   * Optional indexing configuration.
   */
  indexing?: TypeInfoORMIndexingConfig;
  /**
   * Optional ORM-wide observability hooks.
   */
  observability?: {
    /**
     * Called after public ORM operations complete or fail.
     *
     * Hook failures are isolated and never alter ORM behavior.
     */
    onOperation?: TypeInfoORMOperationObserver;
  };
  /**
   * Optional relationship cleanup hook on delete.
   */
  createRelationshipCleanupItem?: (
    relationshipOriginatingItem: ItemRelationshipOriginatingItemInfo,
  ) => Promise<void>;
  /**
   * Optional custom validators by type/field.
   */
  customValidators?: CustomTypeInfoFieldValidatorMap;
};

/**
 * The options determining the usage of DAC features in a {@link TypeInfoORMServiceConfig}.
 * */
export type TypeInfoORMServiceDACOptions =
  | {
      useDAC: true;
      dacConfig: TypeInfoORMDACConfig;
    }
  | {
      useDAC: false;
    };

/**
 * The configuration for the TypeInfoORMService, including DAC features.
 * */
export type TypeInfoORMServiceConfig = BaseTypeInfoORMServiceConfig &
  TypeInfoORMServiceDACOptions;
