import type { HealthStore } from "../Types";
import {
  operationFindingId,
  operationStatsId,
  operationStatsIdentity,
} from "./recordKeys";
import type { TypeInfoORMHealthMonitorOptions } from "./Types";

/** Delete expired Health records and compact pending operation observations in one page. */
export const inspectHealthRecords = async (
  store: HealthStore,
  options: Pick<
    Required<TypeInfoORMHealthMonitorOptions>,
    "retentionPageSize" | "recordRetentionMs"
  >,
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
  const page = await store.listRecords({
    itemsPerPage: options.retentionPageSize,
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
      await store.deleteRecord(record.id);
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
      await store.deleteRecord(record.id);
      deletedCount += 1;
      continue;
    }

    const statsId = operationStatsId(record);
    const existingStats = await store.readRecord(statsId);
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

    await store.putRecord(statsId, {
      kind: "stats",
      status: "complete",
      typeName: record.typeName,
      operation: record.operation,
      scope: "operationStats",
      correlationId: runId,
      count: nextCount,
      value: Math.max(previousMaxDurationMs, durationMs),
      expiresAt: now + options.recordRetentionMs,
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

    await store.putRecord(operationFindingId(statsId), {
      kind: "finding",
      status: "confirmed",
      typeName: record.typeName,
      operation: record.operation,
      scope,
      correlationId: runId,
      count: nextCount,
      value: Math.max(previousMaxDurationMs, durationMs),
      expiresAt: now + options.recordRetentionMs,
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

    await store.deleteRecord(record.id);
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
