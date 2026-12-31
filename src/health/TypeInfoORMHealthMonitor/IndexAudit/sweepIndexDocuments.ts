import type { TypeInfoORMIndexMaintenanceTypeDescriptor } from "../../../api/ORM/TypeInfoORMService";
import type { HealthStore } from "../../Types";
import type { AuditPass } from "../AuditPass";
import {
  auditStructuredDocuments,
  auditTextDocuments,
  type IndexAuditORM,
} from "./auditCandidates";

import type { AuditCheckpointData } from "../checkpoints";

const auditProgressFindingId = (source: "structured" | "text"): string =>
  `health:finding:index-audit-progress:${source}`;

const reportUnsupportedSweep = async (
  store: HealthStore,
  pass: AuditPass,
  source: "structured" | "text",
) => {
  pass.suspiciousCount++;
  await store.putRecord(`health:finding:unsupported-index-sweep:${source}`, {
    kind: "finding",
    status: "open",
    scope: "indexInspectionUnsupported",
    correlationId: pass.runId,
    expiresAt: pass.expiresAt,
    data: { source, enumerationSupported: false },
  });
};

/** Walk structured and text mirrors using the shared deterministic index budget. */
export const sweepIndexDocuments = async (
  orm: IndexAuditORM,
  store: HealthStore,
  pass: AuditPass,
  descriptors: TypeInfoORMIndexMaintenanceTypeDescriptor[],
  checkpoint: AuditCheckpointData,
  initialBudget: number,
): Promise<number> => {
  let remainingBudget = initialBudget;

  while (
    !checkpoint.structuredComplete &&
    remainingBudget > 0 &&
    (!pass.appliesRepairs || pass.remainingRepairs() > 0)
  ) {
    const pageStartCursor = checkpoint.structuredCursor;
    const page = await orm.listStructuredIndexDocuments({
      cursor: pageStartCursor,
      limit: pass.pageLimit(remainingBudget),
    });

    if (!page) {
      if (descriptors.some(({ structuredFields }) => structuredFields.length)) {
        await reportUnsupportedSweep(store, pass, "structured");
      }
      checkpoint.structuredComplete = true;
    } else {
      pass.structuredDocumentsProcessedCount +=
        page.evaluatedCount ?? page.documents.length;
      remainingBudget -= Math.max(
        1,
        page.evaluatedCount ?? page.documents.length,
      );
      const repairDeferredBeforePage = pass.repairDeferred;
      await auditStructuredDocuments(
        orm,
        store,
        pass,
        descriptors,
        page.documents,
      );

      if (pass.repairDeferred && !repairDeferredBeforePage) {
        // A page cursor resumes after this page. Re-run the current page when
        // the repair cap leaves a confirmed item behind so it cannot be skipped.
        checkpoint.structuredCursor = pageStartCursor;
        checkpoint.structuredComplete = false;
        break;
      } else if (page.cursor && page.cursor === pageStartCursor) {
        pass.suspiciousCount += 1;
        await store.putRecord(auditProgressFindingId("structured"), {
          kind: "finding",
          status: "open",
          scope: "structuredIndexAuditNonProgress",
          correlationId: pass.runId,
          expiresAt: pass.expiresAt,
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
    (!pass.appliesRepairs || pass.remainingRepairs() > 0)
  ) {
    const pageStartCursor = checkpoint.textCursor;
    const page = await orm.listTextIndexDocuments({
      cursor: pageStartCursor,
      limit: pass.pageLimit(remainingBudget),
    });

    if (!page) {
      if (descriptors.some(({ textFields }) => textFields.length)) {
        await reportUnsupportedSweep(store, pass, "text");
      }
      checkpoint.textComplete = true;
    } else {
      pass.textDocumentsProcessedCount += page.documents.length;
      remainingBudget -= page.documents.length;
      const repairDeferredBeforePage = pass.repairDeferred;
      await auditTextDocuments(orm, store, pass, descriptors, page.documents);

      if (pass.repairDeferred && !repairDeferredBeforePage) {
        // Preserve the current text page for the next bounded pass when the
        // repair cap leaves a confirmed item behind.
        checkpoint.textCursor = pageStartCursor;
        checkpoint.textComplete = false;
        checkpoint.relationshipCursor = undefined;
        checkpoint.relationshipComplete = false;
      } else if (page.cursor && page.cursor === pageStartCursor) {
        pass.suspiciousCount += 1;
        await store.putRecord(auditProgressFindingId("text"), {
          kind: "finding",
          status: "open",
          scope: "textIndexAuditNonProgress",
          correlationId: pass.runId,
          expiresAt: pass.expiresAt,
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

  return remainingBudget;
};
