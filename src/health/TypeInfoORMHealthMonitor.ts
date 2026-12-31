/**
 * @packageDocumentation
 *
 * Bounded, resumable TypeInfoORM health auditing and guarded repair.
 */
import type {
  TypeInfoORMIndexMaintenanceTypeDescriptor,
  TypeInfoORMService,
} from "../api/ORM/TypeInfoORMService";
import { DriverHealthStore } from "./DriverHealthStore";
import type { HealthStore } from "./Types";
import { createAuditPass } from "./TypeInfoORMHealthMonitor/AuditPass";
import {
  beginAuditRun,
  completeAuditRun,
  recordAuditFailure,
} from "./TypeInfoORMHealthMonitor/auditRun";
import { auditCanonicalItems } from "./TypeInfoORMHealthMonitor/canonicalAudit";
import {
  readFindings,
  readProgress,
  readStatus,
} from "./TypeInfoORMHealthMonitor/diagnostics";
import { probeIndexDocuments } from "./TypeInfoORMHealthMonitor/IndexAudit/probeIndexDocuments";
import { sweepIndexDocuments } from "./TypeInfoORMHealthMonitor/IndexAudit/sweepIndexDocuments";
import { auditRelationships } from "./TypeInfoORMHealthMonitor/relationshipAudit";
import { inspectHealthRecords } from "./TypeInfoORMHealthMonitor/retention";
import type {
  TypeInfoORMHealthFindingsOptions,
  TypeInfoORMHealthFindingsResult,
  TypeInfoORMHealthMonitorConfig,
  TypeInfoORMHealthMonitorOptions,
  TypeInfoORMHealthMonitorRunOptions,
  TypeInfoORMHealthMonitorRunResult,
  TypeInfoORMHealthProgressResult,
  TypeInfoORMHealthStatusOptions,
  TypeInfoORMHealthStatusResult,
} from "./TypeInfoORMHealthMonitor/Types";

export type {
  TypeInfoORMHealthFindingSummary,
  TypeInfoORMHealthFindingsOptions,
  TypeInfoORMHealthFindingsResult,
  TypeInfoORMHealthMonitorConfig,
  TypeInfoORMHealthMonitorOptions,
  TypeInfoORMHealthMonitorRunOptions,
  TypeInfoORMHealthMonitorRunResult,
  TypeInfoORMHealthProgressResult,
  TypeInfoORMHealthRepairMode,
  TypeInfoORMHealthStatusOptions,
  TypeInfoORMHealthStatusResult,
} from "./TypeInfoORMHealthMonitor/Types";

const DEFAULT_RECORD_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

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
  ): Promise<TypeInfoORMHealthStatusResult> => readStatus(this.store, options);

  /** Read audit progress for the requested mode, defaulting to the configured mode. */
  progress = async (
    repairMode = this.options.repairMode,
  ): Promise<TypeInfoORMHealthProgressResult> =>
    readProgress(this.store, repairMode);

  /** Read one bounded Health-store page and return only persisted findings. */
  findings = async (
    options: TypeInfoORMHealthFindingsOptions = {},
  ): Promise<TypeInfoORMHealthFindingsResult> =>
    readFindings(this.store, options);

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
    const run = await beginAuditRun(
      this.store,
      repairMode,
      now,
      this.options.recordRetentionMs,
    );
    const { checkpoint, runId } = run;

    try {
      const pass = createAuditPass(
        runId,
        now + this.options.recordRetentionMs,
        repairMode,
        this.options,
      );
      const indexBudget = this.options.maxIndexDocumentsPerRun;
      await auditCanonicalItems(
        this.orm,
        this.store,
        this.descriptors,
        checkpoint,
        pass,
        this.options.maxCanonicalItemsPerRun,
      );
      const remainingBudget = await sweepIndexDocuments(
        this.orm,
        this.store,
        pass,
        this.descriptors,
        checkpoint,
        indexBudget,
      );
      await auditRelationships(
        this.orm,
        this.store,
        pass,
        checkpoint,
        remainingBudget,
      );
      await probeIndexDocuments(
        this.orm,
        this.store,
        pass,
        this.descriptors,
        this.options,
      );

      const retention = await inspectHealthRecords(
        this.store,
        this.options,
        checkpoint.retentionCursor,
        now,
        runId,
      );
      return await completeAuditRun(
        this.store,
        repairMode,
        run,
        pass,
        retention,
      );
    } catch (error) {
      await recordAuditFailure(
        this.store,
        repairMode,
        run,
        now,
        this.options.recordRetentionMs,
      );
      throw error;
    }
  };
}
