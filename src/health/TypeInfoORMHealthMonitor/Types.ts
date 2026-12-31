import type { TypeInfoORMService } from "../../api/ORM/TypeInfoORMService";
import type { HealthRecord, HealthStore, HealthStoreDriver } from "../Types";

/** Destructive behavior for one Health monitor run. */
export type TypeInfoORMHealthRepairMode = "preview" | "apply";

/** Per-run overrides for the Health monitor. */
export type TypeInfoORMHealthMonitorRunOptions = {
  /** Preview findings without writes, or apply strongly validated repairs. */
  repairMode?: TypeInfoORMHealthRepairMode;
};

/** Bounded options for reading persisted Health status. */
export type TypeInfoORMHealthStatusOptions = {
  /** Maximum Health records summarized in one page. Defaults to 100. */
  itemsPerPage?: number;
  /** Opaque Health-store continuation token. */
  cursor?: string;
};

/** One bounded page of persisted Health status counts. */
export type TypeInfoORMHealthStatusResult = {
  /** Health records examined in this page. */
  examinedRecordCount: number;
  /** Open findings requiring attention or further confirmation. */
  openFindingCount: number;
  /** Confirmed findings not yet marked repaired/dismissed. */
  confirmedFindingCount: number;
  /** Findings already repaired. */
  repairedFindingCount: number;
  /** Pending raw operation observations awaiting compaction. */
  pendingOperationCount: number;
  /** Compacted statistics records retained by Health. */
  statsRecordCount: number;
  /** Repair history records retained by Health. */
  repairRecordCount: number;
  /** Failed Health runs retained in this page. */
  failedRunCount: number;
  /** Opaque continuation token when more Health records remain. */
  cursor?: string;
  /** True when additional persisted Health records remain. */
  continuation: boolean;
};

/** Non-mutating progress snapshot for the active Health audit cycle. */
export type TypeInfoORMHealthProgressResult = {
  /** Active logical audit-cycle run id, when a cycle is in progress. */
  runId?: string;
  /** Persisted lifecycle status for the active cycle/checkpoint. */
  status?: HealthRecord["status"];
  /** Repair mode used by the active logical cycle. */
  repairMode?: TypeInfoORMHealthRepairMode;
  /** Number of bounded passes completed or attempted in the active cycle. */
  passCount: number;
  /** Whether structured index maintenance enumeration is complete. */
  structuredComplete: boolean;
  /** Whether full-text index maintenance enumeration is complete. */
  textComplete: boolean;
  /** Whether the native relationship authority/mirror sweep is complete. */
  relationshipComplete: boolean;
  /** Whether canonical-item inspection is complete. */
  canonicalComplete: boolean;
  /** Type names encountered in the most recent structured-index pass. */
  structuredTypeNames: string[];
  /** Type names encountered in the most recent text-index pass. */
  textTypeNames: string[];
  /** Canonical type currently being inspected, when applicable. */
  canonicalTypeName?: string;
  /** True when Health retention has more records to inspect opportunistically. */
  retentionPending: boolean;
  /** True when the actual index audit requires another bounded pass. */
  continuation: boolean;
  /** Last persisted update timestamp for the logical cycle/checkpoint. */
  updatedAt?: number;
};

/** Bounded filters for listing persisted Health findings. */
export type TypeInfoORMHealthFindingsOptions =
  TypeInfoORMHealthStatusOptions & {
    /** Optional finding status filter. */
    status?: HealthRecord["status"];
    /** Optional TypeInfo type filter. */
    typeName?: string;
    /** Optional finding scope filter. */
    scope?: string;
  };

/** Compact persisted Health finding suitable for operational tooling. */
export type TypeInfoORMHealthFindingSummary = {
  id: string;
  status?: HealthRecord["status"];
  typeName?: string;
  itemId?: string;
  operation?: string;
  scope?: string;
  correlationId?: string;
  count?: number;
  value?: number;
  createdAt: number;
  updatedAt: number;
  expiresAt?: number;
};

/** One bounded page of persisted Health findings. */
export type TypeInfoORMHealthFindingsResult = {
  examinedRecordCount: number;
  findings: TypeInfoORMHealthFindingSummary[];
  cursor?: string;
  continuation: boolean;
};

/** Result summary returned by one bounded Health monitor run. */
export type TypeInfoORMHealthMonitorRunResult = {
  /** Health run record id. */
  runId: string;
  /** Repair mode used by this run. */
  repairMode: TypeInfoORMHealthRepairMode;
  /** 1-based bounded pass number within the logical audit cycle. */
  passNumber: number;
  /** Structured index mirrors returned and inspected in this bounded pass. */
  structuredDocumentsProcessedCount: number;
  /** Full-text index mirrors returned and inspected in this bounded pass. */
  textDocumentsProcessedCount: number;
  /** Type names encountered in structured index mirrors during this pass. */
  structuredTypeNames: string[];
  /** Type names encountered in full-text index mirrors during this pass. */
  textTypeNames: string[];
  /** Total canonical/index candidates examined across the logical cycle. */
  cycleExaminedCount: number;
  /** Total orphan findings observed across the logical cycle. */
  cycleOrphanFindingCount: number;
  /** Total guarded repairs completed across the logical cycle. */
  cycleRepairedCount: number;
  /** Total suspicious conditions observed across the logical cycle. */
  cycleSuspiciousCount: number;
  /** Index document/field mirrors examined. */
  examinedCount: number;
  /** Missing-canonical findings observed. */
  orphanFindingCount: number;
  /** Findings confirmed with strongly consistent canonical reads. */
  confirmedOrphanCount: number;
  /** Guarded orphan, obsolete-field and relationship repairs completed. */
  repairedCount: number;
  /** Canonical items with observed index discrepancies. */
  missingIndexFindingCount: number;
  /** Canonical items reindexed from fresh stored state during this run. */
  reindexedItemCount: number;
  /** Persisted slow-operation records promoted to Health findings. */
  slowOperationFindingCount: number;
  /** Persisted failed-operation records promoted to Health findings. */
  failedOperationFindingCount: number;
  /** Raw operation records consumed during this bounded pass. */
  operationRecordsProcessedCount: number;
  /** Findings that could not be safely scoped or maintained. */
  suspiciousCount: number;
  /** Expired Health records removed during bounded retention cleanup. */
  expiredRecordCount: number;
  /** True when the current index audit cycle requires another run. Retention cleanup continues opportunistically without blocking audit completion. */
  continuation: boolean;
};

/** Shared monitor behavior independent of deployment/runtime choice. */
export type TypeInfoORMHealthMonitorOptions = {
  /** Default repair behavior. Defaults to preview. */
  repairMode?: TypeInfoORMHealthRepairMode;
  /** Maximum index mirrors examined by the deterministic sweep in one run. */
  maxIndexDocumentsPerRun?: number;
  /** Number of opportunistic random keyspace probes attempted per run. */
  indexProbeCount?: number;
  /** Additional index mirrors that random probes may examine per run. Defaults to 0. */
  maxProbeIndexDocumentsPerRun?: number;
  /** Random source used for normalized probe positions. Defaults to Math.random. */
  random?: () => number;
  /** Maximum destructive repairs applied in one run. */
  maxRepairsPerRun?: number;
  /** Maximum canonical items inspected for missing indexes in one run. */
  maxCanonicalItemsPerRun?: number;
  /** Maximum physical index records requested per backend page. */
  indexPageSize?: number;
  /** Finding/repair retention duration. Defaults to seven days. */
  recordRetentionMs?: number;
  /** Maximum Health records considered for expiry cleanup per run. */
  retentionPageSize?: number;
  /** Clock used for run timestamps and retention. */
  now?: () => number;
};

type HealthMonitorStorageConfig =
  | {
      /** Prebuilt Health store. */
      store: HealthStore;
      /** Driver is omitted when a store is supplied. */
      driver?: never;
    }
  | {
      /** Normal ORM-style driver backing the single Health record collection. */
      driver: HealthStoreDriver;
      /** Store is constructed automatically from the driver. */
      store?: never;
    };

/** Configuration for `TypeInfoORMHealthMonitor`. */
export type TypeInfoORMHealthMonitorConfig = TypeInfoORMHealthMonitorOptions &
  HealthMonitorStorageConfig & {
    /** Fully configured ORM instance used by the application. */
    orm: TypeInfoORMService;
  };
