import type { TypeInfoORMService } from "../../api/ORM/TypeInfoORMService";
import type { HealthStore } from "../Types";
import type { AuditPass } from "./AuditPass";
import type { AuditCheckpointData } from "./checkpoints";

/** Use the remaining deterministic index budget to inspect relationship authority and mirrors. */
export const auditRelationships = async (
  orm: Pick<
    TypeInfoORMService,
    "listRelationshipIndexRecords" | "inspectRelationshipIndexRecord"
  >,
  store: HealthStore,
  pass: AuditPass,
  checkpoint: AuditCheckpointData,
  initialBudget: number,
): Promise<void> => {
  let remainingBudget = initialBudget;

  while (
    !checkpoint.relationshipComplete &&
    remainingBudget > 0 &&
    (!pass.appliesRepairs || pass.remainingRepairs() > 0)
  ) {
    const start = checkpoint.relationshipCursor;
    const page = await orm.listRelationshipIndexRecords({
      cursor: start,
      limit: pass.pageLimit(remainingBudget),
    });
    if (!page) {
      checkpoint.relationshipComplete = true;
      break;
    }
    remainingBudget -= Math.max(1, page.evaluatedCount ?? page.records.length);
    if ("unsupported" in page && page.unsupported) {
      pass.suspiciousCount++;
      await store.putRecord(
        "health:finding:relationship-maintenance-unsupported",
        {
          kind: "finding",
          status: "open",
          scope: "relationshipMaintenanceUnsupported",
          correlationId: pass.runId,
          expiresAt: pass.expiresAt,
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
      const canRepair = pass.appliesRepairs && pass.remainingRepairs() > 0;
      const result = await orm.inspectRelationshipIndexRecord(entry, {
        repair: canRepair,
      });
      pass.examinedCount++;
      const id = `health:finding:relationship:${encodeURIComponent(record.diagnosticId ?? JSON.stringify([record.entityId, record.relation, record.direction, record.otherId]))}`;
      if (!result.issues.length) {
        const existing = await store.readRecord(id);
        if (existing && existing.status !== "repaired")
          await store.updateRecord(id, {
            status: "dismissed",
            correlationId: pass.runId,
          });
        continue;
      }
      if ("repairAttempted" in result && result.repairAttempted)
        pass.repairAttemptCount++;
      pass.suspiciousCount++;
      await store.putRecord(id, {
        kind: "finding",
        status: result.repaired
          ? "repaired"
          : result.strong
            ? "confirmed"
            : "open",
        scope: "relationshipIntegrity",
        correlationId: pass.runId,
        expiresAt: pass.expiresAt,
        data: {
          findingType: "relationshipIntegrity",
          issues: result.issues,
          version: record.version,
          direction: record.direction,
          strong: result.strong,
        },
      });
      if (result.repaired) {
        pass.repairedCount++;
        await store.createRecord({
          kind: "repair",
          status: "repaired",
          operation: "relationshipIntegrityRepair",
          correlationId: pass.runId,
          expiresAt: pass.expiresAt,
          data: { findingId: id, issues: result.issues },
        });
      } else if (pass.appliesRepairs && !canRepair) {
        pass.repairDeferred = true;
        deferred = true;
      }
    }
    if (deferred) {
      checkpoint.relationshipCursor = start;
      break;
    }
    if (page.cursor && page.cursor === start) {
      pass.suspiciousCount++;
      await store.putRecord("health:finding:relationship-audit-progress", {
        kind: "finding",
        status: "open",
        scope: "relationshipIndexAuditNonProgress",
        correlationId: pass.runId,
        expiresAt: pass.expiresAt,
      });
      checkpoint.relationshipComplete = true;
      checkpoint.relationshipCursor = undefined;
      break;
    }
    checkpoint.relationshipCursor = page.cursor;
    checkpoint.relationshipComplete = !page.cursor;
  }
};
