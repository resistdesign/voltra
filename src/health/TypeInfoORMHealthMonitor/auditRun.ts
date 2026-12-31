import type { HealthStore } from "../Types";
import type { AuditPass } from "./AuditPass";
import {
  INDEX_AUDIT_CURSOR_VERSION,
  readCheckpoint,
  writeCheckpoint,
} from "./checkpoints";
import type { inspectHealthRecords } from "./retention";
import type {
  TypeInfoORMHealthMonitorRunResult,
  TypeInfoORMHealthRepairMode,
} from "./Types";

const readFiniteNumber = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;

export const readPassCount = (data: Record<string, unknown>): number =>
  readFiniteNumber(data.passCount);

/** Resume the persisted audit cycle or create its initial run and checkpoint. */
export const beginAuditRun = async (
  store: HealthStore,
  repairMode: TypeInfoORMHealthRepairMode,
  now: number,
  recordRetentionMs: number,
) => {
  const checkpoint = await readCheckpoint(store, repairMode);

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
  let runRecord = runId ? await store.readRecord(runId) : undefined;

  if (
    !runId ||
    !runRecord ||
    runRecord.kind !== "run" ||
    runRecord.status === "complete"
  ) {
    runId = await store.createRecord({
      kind: "run",
      status: "running",
      operation: "indexAudit",
      expiresAt: now + recordRetentionMs,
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
    await writeCheckpoint(store, repairMode, checkpoint, "running");
    runRecord = await store.readRecord(runId);
  } else {
    await store.updateRecord(runId, {
      status: "running",
      expiresAt: now + recordRetentionMs,
    });
  }

  if (!runId) {
    throw new Error("Health audit cycle run id was not initialized.");
  }

  const previousRunData = runRecord?.data ?? {};
  const passNumber = readPassCount(previousRunData) + 1;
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

  return {
    checkpoint,
    runId,
    previousRunData,
    passNumber,
    previousCycleExaminedCount,
    previousCycleOrphanFindingCount,
    previousCycleRepairedCount,
    previousCycleSuspiciousCount,
  };
};

type AuditRun = Awaited<ReturnType<typeof beginAuditRun>>;

/** Save the pass position before publishing the run summary. */
export const completeAuditRun = async (
  store: HealthStore,
  repairMode: TypeInfoORMHealthRepairMode,
  run: AuditRun,
  pass: AuditPass,
  retention: Awaited<ReturnType<typeof inspectHealthRecords>>,
): Promise<TypeInfoORMHealthMonitorRunResult> => {
  const {
    checkpoint,
    runId,
    passNumber,
    previousCycleExaminedCount,
    previousCycleOrphanFindingCount,
    previousCycleRepairedCount,
    previousCycleSuspiciousCount,
  } = run;
  checkpoint.retentionCursor = retention.cursor;
  const indexCycleComplete =
    !!checkpoint.structuredComplete &&
    !!checkpoint.textComplete &&
    !!checkpoint.relationshipComplete;
  const continuation =
    !indexCycleComplete || !checkpoint.canonicalComplete || pass.repairDeferred;
  await writeCheckpoint(
    store,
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

  const cycleExaminedCount = previousCycleExaminedCount + pass.examinedCount;
  const cycleOrphanFindingCount =
    previousCycleOrphanFindingCount + pass.orphanFindingCount;
  const cycleRepairedCount =
    previousCycleRepairedCount + pass.repairedCount + pass.reindexedItemCount;
  const cycleSuspiciousCount =
    previousCycleSuspiciousCount + pass.suspiciousCount;
  const currentStructuredTypeNames = Array.from(
    pass.structuredTypeNames,
  ).sort();
  const currentTextTypeNames = Array.from(pass.textTypeNames).sort();

  const result: TypeInfoORMHealthMonitorRunResult = {
    runId,
    repairMode,
    passNumber,
    structuredDocumentsProcessedCount: pass.structuredDocumentsProcessedCount,
    textDocumentsProcessedCount: pass.textDocumentsProcessedCount,
    structuredTypeNames: currentStructuredTypeNames,
    textTypeNames: currentTextTypeNames,
    cycleExaminedCount,
    cycleOrphanFindingCount,
    cycleRepairedCount,
    cycleSuspiciousCount,
    examinedCount: pass.examinedCount,
    orphanFindingCount: pass.orphanFindingCount,
    confirmedOrphanCount: pass.confirmedOrphanCount,
    repairedCount: pass.repairedCount,
    missingIndexFindingCount: pass.missingIndexFindingCount,
    reindexedItemCount: pass.reindexedItemCount,
    slowOperationFindingCount: retention.slowOperationFindingCount,
    failedOperationFindingCount: retention.failedOperationFindingCount,
    operationRecordsProcessedCount: retention.operationRecordsProcessedCount,
    suspiciousCount: pass.suspiciousCount,
    expiredRecordCount: retention.deletedCount,
    continuation,
  };

  await store.updateRecord(runId, {
    status: continuation ? "running" : "complete",
    expiresAt: pass.expiresAt,
    data: {
      ...(result as unknown as Record<string, unknown>),
      passCount: passNumber,
    },
  });

  return result;
};

/** Record a failed pass without masking the error from the audit. */
export const recordAuditFailure = async (
  store: HealthStore,
  repairMode: TypeInfoORMHealthRepairMode,
  run: AuditRun,
  now: number,
  recordRetentionMs: number,
): Promise<void> => {
  const { runId, previousRunData, passNumber } = run;
  try {
    await store.updateRecord(runId, {
      status: "failed",
      expiresAt: now + recordRetentionMs,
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
};
