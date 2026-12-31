import type { HealthRecord, HealthStore } from "../Types";
import { readPassCount } from "./auditRun";
import { auditCheckpointId, readCheckpoint } from "./checkpoints";
import type {
  TypeInfoORMHealthFindingsOptions,
  TypeInfoORMHealthFindingsResult,
  TypeInfoORMHealthFindingSummary,
  TypeInfoORMHealthProgressResult,
  TypeInfoORMHealthRepairMode,
  TypeInfoORMHealthStatusOptions,
  TypeInfoORMHealthStatusResult,
} from "./Types";

const isCurrentFinding = (record: HealthRecord) =>
  record.kind === "finding" &&
  record.scope !== "indexSchemaDrift" &&
  record.scope !== "removedTypeIndex";

const readStringArray = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];

export const readStatus = async (
  store: HealthStore,
  options: TypeInfoORMHealthStatusOptions = {},
): Promise<TypeInfoORMHealthStatusResult> => {
  const page = await store.listRecords({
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

export const readProgress = async (
  store: HealthStore,
  repairMode: TypeInfoORMHealthRepairMode,
): Promise<TypeInfoORMHealthProgressResult> => {
  const checkpointRecord = await store.readRecord(
    auditCheckpointId(repairMode),
  );
  const checkpoint = await readCheckpoint(store, repairMode);
  const runRecord = checkpoint.runId
    ? await store.readRecord(checkpoint.runId)
    : undefined;
  const runData = runRecord?.data ?? {};

  return {
    runId: checkpoint.runId,
    status: runRecord?.status ?? checkpointRecord?.status,
    repairMode:
      runData.repairMode === "preview" || runData.repairMode === "apply"
        ? runData.repairMode
        : undefined,
    passCount: readPassCount(runData),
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

export const readFindings = async (
  store: HealthStore,
  options: TypeInfoORMHealthFindingsOptions = {},
): Promise<TypeInfoORMHealthFindingsResult> => {
  const page = await store.listRecords({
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
        itemId: record.itemId === undefined ? undefined : String(record.itemId),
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
