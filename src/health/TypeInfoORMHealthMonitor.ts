/**
 * @packageDocumentation
 *
 * Bounded, resumable TypeInfoORM health auditing and guarded repair.
 */
import type { DocId } from "../api/Indexing/Types";
import { DATA_ITEM_DB_DRIVER_ERRORS } from "../api/ORM/drivers/common/Types";
import type {
  TypeInfoORMIndexMaintenanceTypeDescriptor,
  TypeInfoORMService,
} from "../api/ORM/TypeInfoORMService";
import { DriverHealthStore } from "./DriverHealthStore";
import type { HealthRecord, HealthStore, HealthStoreDriver } from "./Types";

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

/** Configuration for {@link TypeInfoORMHealthMonitor}. */
export type TypeInfoORMHealthMonitorConfig = TypeInfoORMHealthMonitorOptions &
  HealthMonitorStorageConfig & {
    /** Fully configured ORM instance used by the application. */
    orm: TypeInfoORMService;
  };

type AuditCheckpointData = {
  /** Active logical Health audit-cycle run id. */
  runId?: string;
  /** Version of the opaque structured/text maintenance cursor contract. */
  indexCursorVersion?: number;
  structuredCursor?: string;
  structuredComplete?: boolean;
  textCursor?: string;
  textComplete?: boolean;
  relationshipCursor?: string;
  relationshipComplete?: boolean;
  retentionCursor?: string;
  canonicalTypeName?: string;
  canonicalCursor?: string;
  canonicalComplete?: boolean;
};

type AuditSource = "structured" | "text";

type AuditCandidate = {
  typeName: string;
  docId: DocId;
  source: AuditSource;
  structuredVersion?: number;
  textIndexFields?: string[];
  obsoleteTextField?: string;
};

const auditCheckpointId = (mode: TypeInfoORMHealthRepairMode) =>
  `health:index-audit:${mode}`;
/**
 * Version of Health's persisted structured/text maintenance cursor contract.
 *
 * Maintenance cursors are intentionally opaque to Health. Bump this when a
 * Voltra release changes the backend cursor contract so persisted checkpoints
 * restart enumeration instead of replaying an incompatible token.
 */
const INDEX_AUDIT_CURSOR_VERSION = 5;
const DEFAULT_RECORD_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

const identityKey = (typeName: string, docId: DocId): string =>
  JSON.stringify([typeName, typeof docId, docId]);

const findingId = (typeName: string, docId: DocId): string =>
  `health:finding:orphan:${encodeURIComponent(typeName)}:${encodeURIComponent(
    JSON.stringify([typeof docId, docId]),
  )}`;

const compactHealthKeyHash = (value: string): string => {
  let left = 0x811c9dc5;
  let right = 0x9e3779b9;

  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    left = Math.imul(left ^ code, 0x01000193);
    right = Math.imul(right ^ code, 0x85ebca6b);
  }

  return `${(left >>> 0).toString(16).padStart(8, "0")}${(right >>> 0)
    .toString(16)
    .padStart(8, "0")}`;
};

const operationStatsIdentity = (record: HealthRecord): string =>
  JSON.stringify([
    record.typeName ?? "",
    record.operation ?? "",
    typeof record.data?.queryFingerprint === "string"
      ? record.data.queryFingerprint
      : "",
  ]);

const operationStatsId = (record: HealthRecord): string =>
  `health:stats:operation:${compactHealthKeyHash(
    operationStatsIdentity(record),
  )}`;

const operationFindingId = (statsId: string): string =>
  `health:finding:operation:${statsId.slice("health:stats:operation:".length)}`;

const missingIndexFindingId = (
  typeName: string,
  primaryFieldValue: string | number | boolean | null,
): string =>
  `health:finding:missing-index:${encodeURIComponent(
    typeName,
  )}:${compactHealthKeyHash(
    JSON.stringify([typeof primaryFieldValue, primaryFieldValue]),
  )}`;

const inspectionCapabilityFindingId = (
  typeName: string,
  capability: "structured" | "text",
): string =>
  `health:finding:index-inspection:${encodeURIComponent(
    typeName,
  )}:${capability}`;

const isCurrentFinding = (record: HealthRecord) =>
  record.kind === "finding" &&
  record.scope !== "indexSchemaDrift" &&
  record.scope !== "removedTypeIndex";

const auditProgressFindingId = (source: "structured" | "text"): string =>
  `health:finding:index-audit-progress:${source}`;

const readFiniteNumber = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;

const readStringArray = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];

/**
 * Audit and repair TypeInfoORM operational health in bounded scheduled passes.
 *
 * The class contains no Lambda, Fargate, EventBridge, or queue assumptions.
 * Callers may invoke {@link run}, {@link preview}, or {@link repair} anywhere
 * TypeScript can run, and persisted checkpoint state resumes larger audits.
 */
export class TypeInfoORMHealthMonitor {
  private readonly orm: TypeInfoORMService;
  private readonly store: HealthStore;
  private readonly options: Required<TypeInfoORMHealthMonitorOptions>;
  private readonly descriptors: TypeInfoORMIndexMaintenanceTypeDescriptor[];

  /**
   * @param config Monitor configuration and Health persistence.
   */
  constructor(config: TypeInfoORMHealthMonitorConfig) {
    this.orm = config.orm;
    this.store =
      config.store ??
      new DriverHealthStore(config.driver, {
        now: config.now,
      });
    this.options = {
      repairMode: config.repairMode ?? "preview",
      maxIndexDocumentsPerRun: Math.max(
        1,
        config.maxIndexDocumentsPerRun ?? 200,
      ),
      indexProbeCount: Math.max(0, Math.floor(config.indexProbeCount ?? 0)),
      maxProbeIndexDocumentsPerRun: Math.max(
        0,
        Math.floor(config.maxProbeIndexDocumentsPerRun ?? 0),
      ),
      random: config.random ?? Math.random,
      maxRepairsPerRun: Math.max(0, config.maxRepairsPerRun ?? 20),
      maxCanonicalItemsPerRun: Math.max(
        1,
        config.maxCanonicalItemsPerRun ?? 100,
      ),
      indexPageSize: Math.max(1, config.indexPageSize ?? 100),
      recordRetentionMs: Math.max(
        1,
        config.recordRetentionMs ?? DEFAULT_RECORD_RETENTION_MS,
      ),
      retentionPageSize: Math.max(1, config.retentionPageSize ?? 100),
      now: config.now ?? Date.now,
    };
    this.descriptors = this.orm.getIndexMaintenanceTypeDescriptors();
  }

  /**
   * Read one bounded page of persisted Health status without running audits.
   *
   * @param options Bounded Health-store paging options.
   * @returns Page-local Health counts and continuation state.
   */
  status = async (
    options: TypeInfoORMHealthStatusOptions = {},
  ): Promise<TypeInfoORMHealthStatusResult> => {
    const page = await this.store.listRecords({
      itemsPerPage: Math.max(1, options.itemsPerPage ?? 100),
      cursor: options.cursor,
    });

    let openFindingCount = 0;
    let confirmedFindingCount = 0;
    let repairedFindingCount = 0;
    let pendingOperationCount = 0;
    let statsRecordCount = 0;
    let repairRecordCount = 0;
    let failedRunCount = 0;

    for (const record of page.records) {
      if (isCurrentFinding(record)) {
        if (record.status === "open") {
          openFindingCount += 1;
        } else if (record.status === "confirmed") {
          confirmedFindingCount += 1;
        } else if (record.status === "repaired") {
          repairedFindingCount += 1;
        }
      }

      if (record.kind === "operation" && record.status === "pending") {
        pendingOperationCount += 1;
      }
      if (record.kind === "stats") {
        statsRecordCount += 1;
      }
      if (record.kind === "repair") {
        repairRecordCount += 1;
      }
      if (record.kind === "run" && record.status === "failed") {
        failedRunCount += 1;
      }
    }

    return {
      examinedRecordCount: page.records.length,
      openFindingCount,
      confirmedFindingCount,
      repairedFindingCount,
      pendingOperationCount,
      statsRecordCount,
      repairRecordCount,
      failedRunCount,
      cursor: page.cursor,
      continuation: !!page.cursor,
    };
  };

  /** Read audit progress for the requested mode, defaulting to the configured mode. */
  progress = async (
    repairMode = this.options.repairMode,
  ): Promise<TypeInfoORMHealthProgressResult> => {
    const checkpointRecord = await this.store.readRecord(
      auditCheckpointId(repairMode),
    );
    const checkpoint = await this.readCheckpoint(repairMode);
    const runRecord = checkpoint.runId
      ? await this.store.readRecord(checkpoint.runId)
      : undefined;
    const runData = runRecord?.data ?? {};

    return {
      runId: checkpoint.runId,
      status: runRecord?.status ?? checkpointRecord?.status,
      repairMode:
        runData.repairMode === "preview" || runData.repairMode === "apply"
          ? runData.repairMode
          : undefined,
      passCount: readFiniteNumber(runData.passCount),
      structuredComplete:
        checkpointRecord?.status === "complete" ||
        checkpoint.structuredComplete === true,
      textComplete:
        checkpointRecord?.status === "complete" ||
        checkpoint.textComplete === true,
      relationshipComplete:
        checkpointRecord?.status === "complete" ||
        checkpoint.relationshipComplete === true,
      canonicalComplete:
        checkpointRecord?.status === "complete" ||
        checkpoint.canonicalComplete === true,
      structuredTypeNames: readStringArray(runData.structuredTypeNames),
      textTypeNames: readStringArray(runData.textTypeNames),
      canonicalTypeName: checkpoint.canonicalTypeName,
      retentionPending: !!checkpoint.retentionCursor,
      continuation: checkpointRecord?.status === "running",
      updatedAt: runRecord?.updatedAt ?? checkpointRecord?.updatedAt,
    };
  };

  /** Read one bounded Health-store page and return only persisted findings. */
  findings = async (
    options: TypeInfoORMHealthFindingsOptions = {},
  ): Promise<TypeInfoORMHealthFindingsResult> => {
    const page = await this.store.listRecords({
      itemsPerPage: Math.max(1, options.itemsPerPage ?? 100),
      cursor: options.cursor,
    });
    const findings = page.records
      .filter(isCurrentFinding)
      .filter((record) => !options.status || record.status === options.status)
      .filter(
        (record) => !options.typeName || record.typeName === options.typeName,
      )
      .filter((record) => !options.scope || record.scope === options.scope)
      .map(
        (record): TypeInfoORMHealthFindingSummary => ({
          id: record.id,
          status: record.status,
          typeName: record.typeName,
          itemId:
            record.itemId === undefined ? undefined : String(record.itemId),
          operation: record.operation,
          scope: record.scope,
          correlationId: record.correlationId,
          count: record.count,
          value: record.value,
          createdAt: record.createdAt,
          updatedAt: record.updatedAt,
          expiresAt: record.expiresAt,
        }),
      );

    return {
      examinedRecordCount: page.records.length,
      findings,
      cursor: page.cursor,
      continuation: !!page.cursor,
    };
  };

  /** Run a non-destructive bounded Health audit. */
  preview = async (): Promise<TypeInfoORMHealthMonitorRunResult> =>
    this.run({ repairMode: "preview" });

  /** Run a bounded audit and apply only strongly validated repairs. */
  repair = async (): Promise<TypeInfoORMHealthMonitorRunResult> =>
    this.run({ repairMode: "apply" });

  /**
   * Run one bounded Health pass.
   * @param options Per-run behavior overrides.
   * @returns Run summary and continuation indication.
   */
  run = async (
    options: TypeInfoORMHealthMonitorRunOptions = {},
  ): Promise<TypeInfoORMHealthMonitorRunResult> => {
    const repairMode = options.repairMode ?? this.options.repairMode;
    const now = this.options.now();
    const checkpoint = await this.readCheckpoint(repairMode);

    if (checkpoint.indexCursorVersion !== INDEX_AUDIT_CURSOR_VERSION) {
      checkpoint.indexCursorVersion = INDEX_AUDIT_CURSOR_VERSION;
      checkpoint.structuredCursor = undefined;
      checkpoint.structuredComplete = false;
      checkpoint.textCursor = undefined;
      checkpoint.textComplete = false;
      checkpoint.relationshipCursor = undefined;
      checkpoint.relationshipComplete = false;
    }

    let runId = checkpoint.runId;
    let runRecord = runId ? await this.store.readRecord(runId) : undefined;

    if (
      !runId ||
      !runRecord ||
      runRecord.kind !== "run" ||
      runRecord.status === "complete"
    ) {
      runId = await this.store.createRecord({
        kind: "run",
        status: "running",
        operation: "indexAudit",
        expiresAt: now + this.options.recordRetentionMs,
        data: {
          repairMode,
          passCount: 0,
          cycleExaminedCount: 0,
          cycleOrphanFindingCount: 0,
          cycleRepairedCount: 0,
          cycleSuspiciousCount: 0,
          structuredTypeNames: [],
          textTypeNames: [],
        },
      });
      checkpoint.runId = runId;
      await this.writeCheckpoint(repairMode, checkpoint, "running");
      runRecord = await this.store.readRecord(runId);
    } else {
      await this.store.updateRecord(runId, {
        status: "running",
        expiresAt: now + this.options.recordRetentionMs,
      });
    }

    if (!runId) {
      throw new Error("Health audit cycle run id was not initialized.");
    }

    const previousRunData = runRecord?.data ?? {};
    const passNumber = readFiniteNumber(previousRunData.passCount) + 1;
    const previousCycleExaminedCount = readFiniteNumber(
      previousRunData.cycleExaminedCount,
    );
    const previousCycleOrphanFindingCount = readFiniteNumber(
      previousRunData.cycleOrphanFindingCount,
    );
    const previousCycleRepairedCount = readFiniteNumber(
      previousRunData.cycleRepairedCount,
    );
    const previousCycleSuspiciousCount = readFiniteNumber(
      previousRunData.cycleSuspiciousCount,
    );

    try {
      let examinedCount = 0;
      let orphanFindingCount = 0;
      let confirmedOrphanCount = 0;
      let repairedCount = 0;
      let missingIndexFindingCount = 0;
      let reindexedItemCount = 0;
      let suspiciousCount = 0;
      let structuredDocumentsProcessedCount = 0;
      let textDocumentsProcessedCount = 0;
      const structuredTypeNames = new Set<string>();
      const textTypeNames = new Set<string>();
      let repairDeferred = false;
      let repairAttemptCount = 0;
      const appliesRepairs =
        repairMode === "apply" && this.options.maxRepairsPerRun > 0;
      const remainingRepairs = () =>
        this.options.maxRepairsPerRun - repairAttemptCount;
      const pageLimit = (budget: number) =>
        Math.min(
          budget,
          this.options.indexPageSize,
          appliesRepairs ? Math.max(1, remainingRepairs()) : Infinity,
        );
      const reportUnsupportedSweep = async (source: AuditSource) => {
        suspiciousCount++;
        await this.store.putRecord(
          `health:finding:unsupported-index-sweep:${source}`,
          {
            kind: "finding",
            status: "open",
            scope: "indexInspectionUnsupported",
            correlationId: runId,
            expiresAt: now + this.options.recordRetentionMs,
            data: { source, enumerationSupported: false },
          },
        );
      };
      let remainingBudget = this.options.maxIndexDocumentsPerRun;

      if (!checkpoint.canonicalComplete) {
        const typeNames = this.descriptors
          .filter(
            ({ structuredFields, textFields }) =>
              structuredFields.length || textFields.length,
          )
          .map(({ typeName }) => typeName);
        let remainingCanonicalBudget = this.options.maxCanonicalItemsPerRun;
        let typeIndex = checkpoint.canonicalTypeName
          ? Math.max(0, typeNames.indexOf(checkpoint.canonicalTypeName))
          : 0;

        if (
          checkpoint.canonicalTypeName &&
          !typeNames.includes(checkpoint.canonicalTypeName)
        ) {
          checkpoint.canonicalTypeName = undefined;
          checkpoint.canonicalCursor = undefined;
          typeIndex = 0;
        }

        while (
          typeIndex < typeNames.length &&
          remainingCanonicalBudget > 0 &&
          (!appliesRepairs || remainingRepairs() > 0)
        ) {
          const typeName = typeNames[typeIndex];
          const pageStartCursor =
            checkpoint.canonicalTypeName === typeName
              ? checkpoint.canonicalCursor
              : undefined;
          const page = await this.orm.inspectStoredTypeIndexesPage(typeName, {
            itemsPerPage: pageLimit(remainingCanonicalBudget),
            cursor: pageStartCursor,
          });
          remainingCanonicalBudget -= Math.max(1, page.processedCount);

          for (const capability of page.unsupportedCapabilities) {
            suspiciousCount += 1;
            await this.store.putRecord(
              inspectionCapabilityFindingId(typeName, capability),
              {
                kind: "finding",
                status: "open",
                typeName,
                scope: "indexInspectionUnsupported",
                correlationId: runId,
                expiresAt: now + this.options.recordRetentionMs,
                data: {
                  findingType: "indexInspectionUnsupported",
                  capability,
                },
              },
            );
          }

          for (const unhealthy of page.unhealthyItems) {
            const healthItemId =
              typeof unhealthy.primaryFieldValue === "number"
                ? unhealthy.primaryFieldValue
                : String(unhealthy.primaryFieldValue);
            const currentFindingId = missingIndexFindingId(
              typeName,
              unhealthy.primaryFieldValue,
            );
            const verification =
              await this.orm.verifyStoredItemIndexesForMaintenance(
                typeName,
                unhealthy.primaryFieldValue,
              );

            if (!verification.exists) {
              await this.store.putRecord(currentFindingId, {
                kind: "finding",
                status: "open",
                typeName,
                itemId: healthItemId,
                scope: "canonicalIndexMismatch",
                correlationId: runId,
                expiresAt: now + this.options.recordRetentionMs,
                data: {
                  findingType: "canonicalIndexMismatch",
                  concurrentCanonicalDelete: true,
                },
              });
              continue;
            }

            if (verification.issues.length === 0) {
              const existing = await this.store.readRecord(currentFindingId);
              if (existing) {
                await this.store.updateRecord(currentFindingId, {
                  status: "dismissed",
                  correlationId: runId,
                });
              }
              continue;
            }

            missingIndexFindingCount += 1;
            const stronglyConfirmed = verification.consistency === "strong";
            await this.store.putRecord(currentFindingId, {
              kind: "finding",
              status: stronglyConfirmed ? "confirmed" : "open",
              typeName,
              itemId: healthItemId,
              scope: "canonicalIndexMismatch",
              correlationId: runId,
              expiresAt: now + this.options.recordRetentionMs,
              data: {
                findingType: "canonicalIndexMismatch",
                issues: verification.issues,
                consistency: verification.consistency,
                unsupportedCapabilities: verification.unsupportedCapabilities,
              },
            });

            if (
              !stronglyConfirmed ||
              verification.issues.some(
                (issue) =>
                  issue.kind === "incompatibleCanonicalValue" ||
                  issue.kind === "unscopedStructuredState",
              )
            ) {
              suspiciousCount += 1;
              continue;
            }

            if (!appliesRepairs) continue;

            repairAttemptCount++;
            try {
              await this.orm.reindexStoredItem(
                typeName,
                unhealthy.primaryFieldValue,
                { repairArtifacts: true },
              );

              const postRepair =
                await this.orm.verifyStoredItemIndexesForMaintenance(
                  typeName,
                  unhealthy.primaryFieldValue,
                );

              if (
                postRepair.exists &&
                postRepair.consistency === "strong" &&
                postRepair.issues.length === 0
              ) {
                reindexedItemCount += 1;
                await this.store.updateRecord(currentFindingId, {
                  status: "repaired",
                  correlationId: runId,
                  data: {
                    findingType: "canonicalIndexMismatch",
                    issues: verification.issues,
                    consistency: verification.consistency,
                    postRepairVerified: true,
                  },
                });
              } else {
                suspiciousCount += 1;
                await this.store.updateRecord(currentFindingId, {
                  status: "open",
                  correlationId: runId,
                  data: {
                    findingType: "canonicalIndexMismatch",
                    issues: postRepair.issues,
                    consistency: postRepair.consistency,
                    postRepairVerified: false,
                    concurrentCanonicalDelete: !postRepair.exists,
                  },
                });
              }
            } catch (error: any) {
              if (
                error?.message === DATA_ITEM_DB_DRIVER_ERRORS.ITEM_NOT_FOUND
              ) {
                await this.store.updateRecord(currentFindingId, {
                  status: "open",
                  correlationId: runId,
                  data: {
                    findingType: "canonicalIndexMismatch",
                    issues: verification.issues,
                    concurrentCanonicalDelete: true,
                  },
                });
                continue;
              }

              suspiciousCount++;
              await this.store.updateRecord(currentFindingId, {
                status: "open",
                correlationId: runId,
                data: {
                  findingType: "canonicalIndexMismatch",
                  issues: verification.issues,
                  repairFailed: true,
                },
              });
            }
          }

          if (page.cursor && page.cursor === pageStartCursor) {
            suspiciousCount += 1;
            await this.store.putRecord(
              inspectionCapabilityFindingId(typeName, "structured"),
              {
                kind: "finding",
                status: "open",
                typeName,
                scope: "canonicalAuditNonProgress",
                correlationId: runId,
                expiresAt: now + this.options.recordRetentionMs,
                data: {
                  findingType: "canonicalAuditNonProgress",
                },
              },
            );
            typeIndex += 1;
            checkpoint.canonicalTypeName = typeNames[typeIndex];
            checkpoint.canonicalCursor = undefined;
            continue;
          }

          if (page.cursor) {
            checkpoint.canonicalTypeName = typeName;
            checkpoint.canonicalCursor = page.cursor;
            continue;
          }

          typeIndex += 1;
          checkpoint.canonicalTypeName = typeNames[typeIndex];
          checkpoint.canonicalCursor = undefined;
        }

        checkpoint.canonicalComplete = typeIndex >= typeNames.length;
      }

      const auditCandidate = async (
        candidate: AuditCandidate,
      ): Promise<void> => {
        const verification = await this.orm.verifyStoredItemForIndexMaintenance(
          candidate.typeName,
          candidate.docId,
        );
        examinedCount += 1;

        if (verification.exists) {
          const field = candidate.obsoleteTextField;
          if (!field) return;
          const strong = verification.consistency === "strong";
          let repaired = false;
          if (strong && appliesRepairs && remainingRepairs() > 0) {
            repairAttemptCount++;
            try {
              repaired = await this.orm.cleanupObsoleteTextIndex(
                candidate.typeName,
                candidate.docId,
                field,
              );
            } catch {
              // Report the unresolved artifact and retry during a later sweep.
            }
          }
          if (repaired) repairedCount++;
          else suspiciousCount++;
          await this.store.putRecord(
            `health:finding:obsolete-text:${compactHealthKeyHash(JSON.stringify([field, candidate.docId]))}`,
            {
              kind: "finding",
              status: repaired ? "repaired" : strong ? "confirmed" : "open",
              typeName: candidate.typeName,
              itemId: candidate.docId,
              scope: "obsoleteTextIndex",
              correlationId: runId,
              expiresAt: now + this.options.recordRetentionMs,
              data: { indexField: field },
            },
          );
          return;
        }

        orphanFindingCount += 1;
        const confirmed = verification.consistency === "strong";
        if (confirmed) {
          confirmedOrphanCount += 1;
        }

        await this.store.putRecord(
          findingId(candidate.typeName, candidate.docId),
          {
            kind: "finding",
            status: confirmed ? "confirmed" : "open",
            typeName: candidate.typeName,
            itemId: candidate.docId,
            scope: "orphanedIndex",
            correlationId: runId,
            expiresAt: now + this.options.recordRetentionMs,
            data: {
              findingType: "orphanedIndex",
              source: candidate.source,
              consistency: verification.consistency,
              ...(candidate.structuredVersion !== undefined
                ? { structuredVersion: candidate.structuredVersion }
                : {}),
            },
          },
        );

        if (!appliesRepairs || !confirmed || remainingRepairs() <= 0) {
          if (appliesRepairs && confirmed && remainingRepairs() <= 0) {
            repairDeferred = true;
          }
          return;
        }

        repairAttemptCount++;
        const cleanup = await this.orm
          .cleanupOrphanedIndexState(candidate.typeName, candidate.docId, {
            structuredVersion: candidate.structuredVersion,
            textIndexFields: candidate.textIndexFields,
          })
          .catch(() => ({ status: "repairFailed" as const }));

        await this.store.createRecord({
          kind: "repair",
          status:
            cleanup.status === "cleaned" ||
            cleanup.status === "concurrentCanonicalRestored"
              ? "repaired"
              : "open",
          typeName: candidate.typeName,
          itemId: candidate.docId,
          operation: "orphanedIndexCleanup",
          correlationId: runId,
          expiresAt: now + this.options.recordRetentionMs,
          data: cleanup,
        });

        if (
          cleanup.status === "cleaned" ||
          cleanup.status === "concurrentCanonicalRestored"
        ) {
          repairedCount += 1;
          await this.store.updateRecord(
            findingId(candidate.typeName, candidate.docId),
            {
              status: "repaired",
              correlationId: runId,
            },
          );
        } else {
          suspiciousCount += 1;
        }
      };

      const auditStructuredDocuments = async (
        documents: Array<{
          docId: DocId;
          typeName?: string;
          fields: Record<string, unknown>;
          version?: number;
        }>,
      ): Promise<void> => {
        for (const document of documents) {
          const descriptor = this.descriptors.find(
            (entry) => entry.typeName === document.typeName,
          );
          if (
            descriptor &&
            Object.keys(document.fields).length > 0 &&
            Object.keys(document.fields).every((field) =>
              field.startsWith(descriptor.qualifiedFieldPrefix),
            )
          ) {
            structuredTypeNames.add(descriptor.typeName);
            await auditCandidate({
              typeName: descriptor.typeName,
              docId: document.docId,
              source: "structured",
              structuredVersion: document.version,
            });
          } else if (Object.keys(document.fields).length > 0) {
            suspiciousCount += 1;
            await this.store.createRecord({
              kind: "finding",
              status: "open",
              itemId: document.docId,
              scope: "unscopedStructuredIndex",
              correlationId: runId,
              expiresAt: now + this.options.recordRetentionMs,
              data: {
                findingType: "unscopedStructuredIndex",
                fieldCount: Object.keys(document.fields).length,
              },
            });
          }
        }
      };

      const auditTextDocuments = async (
        documents: Array<{ docId: DocId; indexField: string }>,
      ): Promise<void> => {
        for (const document of documents) {
          const matches = this.descriptors.filter((descriptor) =>
            document.indexField.startsWith(descriptor.qualifiedFieldPrefix),
          );
          if (matches.length === 1) {
            const [descriptor] = matches;
            textTypeNames.add(descriptor.typeName);
            await auditCandidate({
              typeName: descriptor.typeName,
              docId: document.docId,
              source: "text",
              textIndexFields: [document.indexField],
              obsoleteTextField: descriptor.textFields.includes(
                document.indexField,
              )
                ? undefined
                : document.indexField,
            });
          } else {
            suspiciousCount += 1;
            await this.store.createRecord({
              kind: "finding",
              status: "open",
              itemId: document.docId,
              scope: "unscopedTextIndex",
              correlationId: runId,
              expiresAt: now + this.options.recordRetentionMs,
              data: {
                findingType: "unscopedTextIndex",
                indexField: document.indexField,
              },
            });
          }
        }
      };

      const runStructuredProbe = async (
        probe: number,
        budget: number,
      ): Promise<number> => {
        let remaining = budget;
        let cursor: string | undefined;
        let firstPage = true;

        while (remaining > 0 && (!appliesRepairs || remainingRepairs() > 0)) {
          const pageStartCursor = cursor;
          const page = await this.orm.listStructuredIndexDocuments({
            cursor,
            ...(firstPage ? { probe } : {}),
            limit: pageLimit(remaining),
          });

          if (!page || page.documents.length === 0) {
            break;
          }

          structuredDocumentsProcessedCount +=
            page.evaluatedCount ?? page.documents.length;
          remaining -= Math.max(
            1,
            page.evaluatedCount ?? page.documents.length,
          );
          await auditStructuredDocuments(page.documents);

          if (!page.cursor || page.cursor === pageStartCursor) {
            break;
          }

          cursor = page.cursor;
          firstPage = false;
        }

        return budget - remaining;
      };

      const runTextProbe = async (
        probe: number,
        budget: number,
      ): Promise<number> => {
        let remaining = budget;
        let cursor: string | undefined;
        let firstPage = true;

        while (remaining > 0 && (!appliesRepairs || remainingRepairs() > 0)) {
          const pageStartCursor = cursor;
          const page = await this.orm.listTextIndexDocuments({
            cursor,
            ...(firstPage ? { probe } : {}),
            limit: pageLimit(remaining),
          });

          if (!page || page.documents.length === 0) {
            break;
          }

          textDocumentsProcessedCount += page.documents.length;
          remaining -= page.documents.length;
          await auditTextDocuments(page.documents);

          if (!page.cursor || page.cursor === pageStartCursor) {
            break;
          }

          cursor = page.cursor;
          firstPage = false;
        }

        return budget - remaining;
      };

      while (
        !checkpoint.structuredComplete &&
        remainingBudget > 0 &&
        (!appliesRepairs || remainingRepairs() > 0)
      ) {
        const pageStartCursor = checkpoint.structuredCursor;
        const page = await this.orm.listStructuredIndexDocuments({
          cursor: pageStartCursor,
          limit: pageLimit(remainingBudget),
        });

        if (!page) {
          if (
            this.descriptors.some(
              ({ structuredFields }) => structuredFields.length,
            )
          ) {
            await reportUnsupportedSweep("structured");
          }
          checkpoint.structuredComplete = true;
        } else {
          structuredDocumentsProcessedCount +=
            page.evaluatedCount ?? page.documents.length;
          remainingBudget -= Math.max(
            1,
            page.evaluatedCount ?? page.documents.length,
          );
          const repairDeferredBeforePage = repairDeferred;
          await auditStructuredDocuments(page.documents);

          if (repairDeferred && !repairDeferredBeforePage) {
            // A page cursor resumes after this page. Re-run the current page when
            // the repair cap leaves a confirmed item behind so it cannot be skipped.
            checkpoint.structuredCursor = pageStartCursor;
            checkpoint.structuredComplete = false;
            break;
          } else if (page.cursor && page.cursor === pageStartCursor) {
            suspiciousCount += 1;
            await this.store.putRecord(auditProgressFindingId("structured"), {
              kind: "finding",
              status: "open",
              scope: "structuredIndexAuditNonProgress",
              correlationId: runId,
              expiresAt: now + this.options.recordRetentionMs,
              data: {
                findingType: "structuredIndexAuditNonProgress",
              },
            });
            checkpoint.structuredCursor = undefined;
            checkpoint.structuredComplete = true;
          } else {
            checkpoint.structuredCursor = page.cursor;
            checkpoint.structuredComplete = !page.cursor;
          }
        }
      }

      if (
        !checkpoint.textComplete &&
        remainingBudget > 0 &&
        (!appliesRepairs || remainingRepairs() > 0)
      ) {
        const pageStartCursor = checkpoint.textCursor;
        const page = await this.orm.listTextIndexDocuments({
          cursor: pageStartCursor,
          limit: pageLimit(remainingBudget),
        });

        if (!page) {
          if (this.descriptors.some(({ textFields }) => textFields.length)) {
            await reportUnsupportedSweep("text");
          }
          checkpoint.textComplete = true;
        } else {
          textDocumentsProcessedCount += page.documents.length;
          remainingBudget -= page.documents.length;
          const repairDeferredBeforePage = repairDeferred;
          await auditTextDocuments(page.documents);

          if (repairDeferred && !repairDeferredBeforePage) {
            // Preserve the current text page for the next bounded pass when the
            // repair cap leaves a confirmed item behind.
            checkpoint.textCursor = pageStartCursor;
            checkpoint.textComplete = false;
            checkpoint.relationshipCursor = undefined;
            checkpoint.relationshipComplete = false;
          } else if (page.cursor && page.cursor === pageStartCursor) {
            suspiciousCount += 1;
            await this.store.putRecord(auditProgressFindingId("text"), {
              kind: "finding",
              status: "open",
              scope: "textIndexAuditNonProgress",
              correlationId: runId,
              expiresAt: now + this.options.recordRetentionMs,
              data: {
                findingType: "textIndexAuditNonProgress",
              },
            });
            checkpoint.textCursor = undefined;
            checkpoint.textComplete = true;
          } else {
            checkpoint.textCursor = page.cursor;
            checkpoint.textComplete = !page.cursor;
          }
        }
      }

      while (
        !checkpoint.relationshipComplete &&
        remainingBudget > 0 &&
        (!appliesRepairs || remainingRepairs() > 0)
      ) {
        const start = checkpoint.relationshipCursor;
        const page = await this.orm.listRelationshipIndexRecords({
          cursor: start,
          limit: pageLimit(remainingBudget),
        });
        if (!page) {
          checkpoint.relationshipComplete = true;
          break;
        }
        remainingBudget -= Math.max(
          1,
          page.evaluatedCount ?? page.records.length,
        );
        if ("unsupported" in page && page.unsupported) {
          suspiciousCount++;
          await this.store.putRecord(
            "health:finding:relationship-maintenance-unsupported",
            {
              kind: "finding",
              status: "open",
              scope: "relationshipMaintenanceUnsupported",
              correlationId: runId,
              expiresAt: now + this.options.recordRetentionMs,
            },
          );
        }

        let deferred = false;
        for (const entry of page.records) {
          const record =
            entry.kind === "native"
              ? entry.record
              : {
                  entityId: entry.item.fromTypeName,
                  relation: entry.item.fromTypeFieldName,
                  direction: "canonical",
                  otherId: entry.item.id,
                  version: undefined,
                  diagnosticId: undefined,
                };
          const canRepair = appliesRepairs && remainingRepairs() > 0;
          const result = await this.orm.inspectRelationshipIndexRecord(entry, {
            repair: canRepair,
          });
          examinedCount++;
          const id = `health:finding:relationship:${encodeURIComponent(record.diagnosticId ?? JSON.stringify([record.entityId, record.relation, record.direction, record.otherId]))}`;
          if (!result.issues.length) {
            const existing = await this.store.readRecord(id);
            if (existing && existing.status !== "repaired")
              await this.store.updateRecord(id, {
                status: "dismissed",
                correlationId: runId,
              });
            continue;
          }
          if ("repairAttempted" in result && result.repairAttempted)
            repairAttemptCount++;
          suspiciousCount++;
          await this.store.putRecord(id, {
            kind: "finding",
            status: result.repaired
              ? "repaired"
              : result.strong
                ? "confirmed"
                : "open",
            scope: "relationshipIntegrity",
            correlationId: runId,
            expiresAt: now + this.options.recordRetentionMs,
            data: {
              findingType: "relationshipIntegrity",
              issues: result.issues,
              version: record.version,
              direction: record.direction,
              strong: result.strong,
            },
          });
          if (result.repaired) {
            repairedCount++;
            await this.store.createRecord({
              kind: "repair",
              status: "repaired",
              operation: "relationshipIntegrityRepair",
              correlationId: runId,
              expiresAt: now + this.options.recordRetentionMs,
              data: { findingId: id, issues: result.issues },
            });
          } else if (appliesRepairs && !canRepair) {
            repairDeferred = true;
            deferred = true;
          }
        }
        if (deferred) {
          checkpoint.relationshipCursor = start;
          break;
        }
        if (page.cursor && page.cursor === start) {
          suspiciousCount++;
          await this.store.putRecord(
            "health:finding:relationship-audit-progress",
            {
              kind: "finding",
              status: "open",
              scope: "relationshipIndexAuditNonProgress",
              correlationId: runId,
              expiresAt: now + this.options.recordRetentionMs,
            },
          );
          checkpoint.relationshipComplete = true;
          checkpoint.relationshipCursor = undefined;
          break;
        }
        checkpoint.relationshipCursor = page.cursor;
        checkpoint.relationshipComplete = !page.cursor;
      }

      // Preserve deterministic sweep progress before opportunistic probes.
      let remainingProbeBudget = this.options.maxProbeIndexDocumentsPerRun;
      for (
        let probeIndex = 0;
        probeIndex < this.options.indexProbeCount &&
        remainingProbeBudget > 0 &&
        !repairDeferred;
        probeIndex += 1
      ) {
        const randomValue = this.options.random();
        const probe =
          typeof randomValue === "number" && Number.isFinite(randomValue)
            ? Math.max(0, Math.min(0.9999999999999999, randomValue))
            : 0;
        const probesRemaining = this.options.indexProbeCount - probeIndex;
        const probeBudget = Math.max(
          1,
          Math.floor(remainingProbeBudget / probesRemaining),
        );
        let structuredUsed = 0;
        let textUsed = 0;

        if (probeIndex % 2 === 0) {
          structuredUsed = await runStructuredProbe(probe, probeBudget);
          textUsed = await runTextProbe(
            probe,
            Math.max(0, probeBudget - structuredUsed),
          );
        } else {
          textUsed = await runTextProbe(probe, probeBudget);
          structuredUsed = await runStructuredProbe(
            probe,
            Math.max(0, probeBudget - textUsed),
          );
        }

        remainingProbeBudget -= structuredUsed + textUsed;
      }

      const retention = await this.inspectHealthRecords(
        checkpoint.retentionCursor,
        now,
        runId,
      );
      checkpoint.retentionCursor = retention.cursor;
      const indexCycleComplete =
        !!checkpoint.structuredComplete &&
        !!checkpoint.textComplete &&
        !!checkpoint.relationshipComplete;
      const continuation =
        !indexCycleComplete || !checkpoint.canonicalComplete || repairDeferred;
      await this.writeCheckpoint(
        repairMode,
        continuation
          ? checkpoint
          : {
              runId,
              indexCursorVersion: checkpoint.indexCursorVersion,
              retentionCursor: checkpoint.retentionCursor,
            },
        continuation ? "running" : "complete",
      );

      const cycleExaminedCount = previousCycleExaminedCount + examinedCount;
      const cycleOrphanFindingCount =
        previousCycleOrphanFindingCount + orphanFindingCount;
      const cycleRepairedCount =
        previousCycleRepairedCount + repairedCount + reindexedItemCount;
      const cycleSuspiciousCount =
        previousCycleSuspiciousCount + suspiciousCount;
      const currentStructuredTypeNames = Array.from(structuredTypeNames).sort();
      const currentTextTypeNames = Array.from(textTypeNames).sort();

      const result: TypeInfoORMHealthMonitorRunResult = {
        runId,
        repairMode,
        passNumber,
        structuredDocumentsProcessedCount,
        textDocumentsProcessedCount,
        structuredTypeNames: currentStructuredTypeNames,
        textTypeNames: currentTextTypeNames,
        cycleExaminedCount,
        cycleOrphanFindingCount,
        cycleRepairedCount,
        cycleSuspiciousCount,
        examinedCount,
        orphanFindingCount,
        confirmedOrphanCount,
        repairedCount,
        missingIndexFindingCount,
        reindexedItemCount,
        slowOperationFindingCount: retention.slowOperationFindingCount,
        failedOperationFindingCount: retention.failedOperationFindingCount,
        operationRecordsProcessedCount:
          retention.operationRecordsProcessedCount,
        suspiciousCount,
        expiredRecordCount: retention.deletedCount,
        continuation,
      };

      await this.store.updateRecord(runId, {
        status: continuation ? "running" : "complete",
        expiresAt: now + this.options.recordRetentionMs,
        data: {
          ...(result as unknown as Record<string, unknown>),
          passCount: passNumber,
        },
      });

      return result;
    } catch (error) {
      try {
        await this.store.updateRecord(runId, {
          status: "failed",
          expiresAt: now + this.options.recordRetentionMs,
          data: {
            ...previousRunData,
            repairMode,
            passCount: passNumber,
            failureCount: readFiniteNumber(previousRunData.failureCount) + 1,
          },
        });
      } catch (_healthStoreError) {
        // Preserve the original monitor failure if Health persistence also fails.
      }

      throw error;
    }
  };

  private readCheckpoint = async (
    repairMode: TypeInfoORMHealthRepairMode,
  ): Promise<AuditCheckpointData> => {
    const checkpoint = await this.store.readRecord(
      auditCheckpointId(repairMode),
    );
    const data = checkpoint?.data;

    if (!data || typeof data !== "object") {
      return {};
    }

    return {
      runId: typeof data.runId === "string" ? data.runId : undefined,
      indexCursorVersion:
        typeof data.indexCursorVersion === "number"
          ? data.indexCursorVersion
          : undefined,
      structuredCursor:
        typeof data.structuredCursor === "string"
          ? data.structuredCursor
          : undefined,
      structuredComplete: data.structuredComplete === true,
      textCursor:
        typeof data.textCursor === "string" ? data.textCursor : undefined,
      textComplete: data.textComplete === true,
      relationshipCursor:
        typeof data.relationshipCursor === "string"
          ? data.relationshipCursor
          : undefined,
      relationshipComplete: data.relationshipComplete === true,
      retentionCursor:
        typeof data.retentionCursor === "string"
          ? data.retentionCursor
          : undefined,
      canonicalTypeName:
        typeof data.canonicalTypeName === "string"
          ? data.canonicalTypeName
          : undefined,
      canonicalCursor:
        typeof data.canonicalCursor === "string"
          ? data.canonicalCursor
          : undefined,
      canonicalComplete: data.canonicalComplete === true,
    };
  };

  private writeCheckpoint = async (
    repairMode: TypeInfoORMHealthRepairMode,
    data: AuditCheckpointData,
    status: HealthRecord["status"],
  ): Promise<void> => {
    await this.store.putRecord(auditCheckpointId(repairMode), {
      kind: "checkpoint",
      status,
      operation: "indexAudit",
      data,
    });
  };

  private inspectHealthRecords = async (
    cursor: string | undefined,
    now: number,
    runId: string,
  ): Promise<{
    deletedCount: number;
    slowOperationFindingCount: number;
    failedOperationFindingCount: number;
    operationRecordsProcessedCount: number;
    cursor?: string;
  }> => {
    const page = await this.store.listRecords({
      itemsPerPage: this.options.retentionPageSize,
      cursor,
    });
    let deletedCount = 0;
    let slowOperationFindingCount = 0;
    let failedOperationFindingCount = 0;
    let operationRecordsProcessedCount = 0;

    for (const record of page.records) {
      if (
        !record.id.startsWith("health:index-audit") &&
        record.expiresAt !== undefined &&
        record.expiresAt <= now
      ) {
        await this.store.deleteRecord(record.id);
        deletedCount += 1;
        continue;
      }

      if (record.kind !== "operation" || record.status !== "pending") {
        continue;
      }

      const scope =
        record.scope === "failedOperation"
          ? "failedOperation"
          : record.scope === "slowOperation"
            ? "slowOperation"
            : undefined;

      if (!scope) {
        await this.store.deleteRecord(record.id);
        deletedCount += 1;
        continue;
      }

      const statsId = operationStatsId(record);
      const existingStats = await this.store.readRecord(statsId);
      const previousCount = existingStats?.count ?? 0;
      const previousData = existingStats?.data ?? {};
      const durationMs = record.value ?? 0;
      const previousTotalDurationMs =
        typeof previousData.totalDurationMs === "number"
          ? previousData.totalDurationMs
          : 0;
      const previousMaxDurationMs =
        typeof previousData.maxDurationMs === "number"
          ? previousData.maxDurationMs
          : 0;
      const previousFailureCount =
        typeof previousData.failureCount === "number"
          ? previousData.failureCount
          : 0;
      const previousResultCountTotal =
        typeof previousData.resultCountTotal === "number"
          ? previousData.resultCountTotal
          : 0;
      const nextCount = previousCount + 1;
      const queryFingerprint =
        typeof record.data?.queryFingerprint === "string"
          ? record.data.queryFingerprint
          : undefined;
      const startedAt =
        typeof record.data?.startedAt === "number"
          ? record.data.startedAt
          : undefined;
      const resultCount =
        typeof record.data?.resultCount === "number"
          ? record.data.resultCount
          : undefined;

      await this.store.putRecord(statsId, {
        kind: "stats",
        status: "complete",
        typeName: record.typeName,
        operation: record.operation,
        scope: "operationStats",
        correlationId: runId,
        count: nextCount,
        value: Math.max(previousMaxDurationMs, durationMs),
        expiresAt: now + this.options.recordRetentionMs,
        data: {
          aggregationIdentity: operationStatsIdentity(record),
          ...(queryFingerprint ? { queryFingerprint } : {}),
          totalDurationMs: previousTotalDurationMs + durationMs,
          maxDurationMs: Math.max(previousMaxDurationMs, durationMs),
          lastDurationMs: durationMs,
          failureCount:
            previousFailureCount + (scope === "failedOperation" ? 1 : 0),
          resultCountTotal: previousResultCountTotal + (resultCount ?? 0),
          ...(startedAt !== undefined ? { lastStartedAt: startedAt } : {}),
        },
      });

      await this.store.putRecord(operationFindingId(statsId), {
        kind: "finding",
        status: "confirmed",
        typeName: record.typeName,
        operation: record.operation,
        scope,
        correlationId: runId,
        count: nextCount,
        value: Math.max(previousMaxDurationMs, durationMs),
        expiresAt: now + this.options.recordRetentionMs,
        data: {
          findingType: scope,
          statsRecordId: statsId,
          ...(queryFingerprint ? { queryFingerprint } : {}),
          sampleCount: nextCount,
          totalDurationMs: previousTotalDurationMs + durationMs,
          maxDurationMs: Math.max(previousMaxDurationMs, durationMs),
          failureCount:
            previousFailureCount + (scope === "failedOperation" ? 1 : 0),
        },
      });

      await this.store.deleteRecord(record.id);
      deletedCount += 1;
      operationRecordsProcessedCount += 1;

      if (scope === "failedOperation") {
        failedOperationFindingCount += 1;
      } else {
        slowOperationFindingCount += 1;
      }
    }

    return {
      deletedCount,
      slowOperationFindingCount,
      failedOperationFindingCount,
      operationRecordsProcessedCount,
      cursor: page.cursor,
    };
  };
}
