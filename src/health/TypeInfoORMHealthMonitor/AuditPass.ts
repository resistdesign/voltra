import type {
  TypeInfoORMHealthMonitorOptions,
  TypeInfoORMHealthRepairMode,
} from "./Types";

/** Request-local audit counters and the shared repair allowance. */
export const createAuditPass = (
  runId: string,
  expiresAt: number,
  repairMode: TypeInfoORMHealthRepairMode,
  {
    maxRepairsPerRun,
    indexPageSize,
  }: Pick<
    Required<TypeInfoORMHealthMonitorOptions>,
    "maxRepairsPerRun" | "indexPageSize"
  >,
) => {
  const appliesRepairs = repairMode === "apply" && maxRepairsPerRun > 0;
  const pass = {
    runId,
    expiresAt,
    examinedCount: 0,
    orphanFindingCount: 0,
    confirmedOrphanCount: 0,
    repairedCount: 0,
    missingIndexFindingCount: 0,
    reindexedItemCount: 0,
    suspiciousCount: 0,
    structuredDocumentsProcessedCount: 0,
    textDocumentsProcessedCount: 0,
    structuredTypeNames: new Set<string>(),
    textTypeNames: new Set<string>(),
    repairDeferred: false,
    repairAttemptCount: 0,
    appliesRepairs,
    remainingRepairs: (): number => maxRepairsPerRun - pass.repairAttemptCount,
    pageLimit: (budget: number): number =>
      Math.min(
        budget,
        indexPageSize,
        appliesRepairs ? Math.max(1, pass.remainingRepairs()) : Infinity,
      ),
  };
  return pass;
};

export type AuditPass = ReturnType<typeof createAuditPass>;
