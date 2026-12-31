import type { HealthRecord, HealthStore } from "../Types";
import type { TypeInfoORMHealthRepairMode } from "./Types";

export type AuditCheckpointData = {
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

export const auditCheckpointId = (mode: TypeInfoORMHealthRepairMode) =>
  `health:index-audit:${mode}`;
/**
 * Version of Health's persisted structured/text maintenance cursor contract.
 *
 * Maintenance cursors are intentionally opaque to Health. Bump this when a
 * Voltra release changes the backend cursor contract so persisted checkpoints
 * restart enumeration instead of replaying an incompatible token.
 */
export const INDEX_AUDIT_CURSOR_VERSION = 5;

export const readCheckpoint = async (
  store: HealthStore,
  repairMode: TypeInfoORMHealthRepairMode,
): Promise<AuditCheckpointData> => {
  const checkpoint = await store.readRecord(auditCheckpointId(repairMode));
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

export const writeCheckpoint = async (
  store: HealthStore,
  repairMode: TypeInfoORMHealthRepairMode,
  data: AuditCheckpointData,
  status: HealthRecord["status"],
): Promise<void> => {
  await store.putRecord(auditCheckpointId(repairMode), {
    kind: "checkpoint",
    status,
    operation: "indexAudit",
    data,
  });
};
