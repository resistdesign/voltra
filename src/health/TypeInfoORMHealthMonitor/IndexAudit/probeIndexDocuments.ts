import type { TypeInfoORMIndexMaintenanceTypeDescriptor } from "../../../api/ORM/TypeInfoORMService";
import type { HealthStore } from "../../Types";
import type { AuditPass } from "../AuditPass";
import {
  auditStructuredDocuments,
  auditTextDocuments,
  type IndexAuditORM,
} from "./auditCandidates";

import type { TypeInfoORMHealthMonitorOptions } from "../Types";

const runStructuredProbe = async (
  orm: IndexAuditORM,
  store: HealthStore,
  pass: AuditPass,
  descriptors: TypeInfoORMIndexMaintenanceTypeDescriptor[],
  probe: number,
  budget: number,
): Promise<number> => {
  let remaining = budget;
  let cursor: string | undefined;
  let firstPage = true;

  while (
    remaining > 0 &&
    (!pass.appliesRepairs || pass.remainingRepairs() > 0)
  ) {
    const pageStartCursor = cursor;
    const page = await orm.listStructuredIndexDocuments({
      cursor,
      ...(firstPage ? { probe } : {}),
      limit: pass.pageLimit(remaining),
    });

    if (!page || page.documents.length === 0) {
      break;
    }

    pass.structuredDocumentsProcessedCount +=
      page.evaluatedCount ?? page.documents.length;
    remaining -= Math.max(1, page.evaluatedCount ?? page.documents.length);
    await auditStructuredDocuments(
      orm,
      store,
      pass,
      descriptors,
      page.documents,
    );

    if (!page.cursor || page.cursor === pageStartCursor) {
      break;
    }

    cursor = page.cursor;
    firstPage = false;
  }

  return budget - remaining;
};

const runTextProbe = async (
  orm: IndexAuditORM,
  store: HealthStore,
  pass: AuditPass,
  descriptors: TypeInfoORMIndexMaintenanceTypeDescriptor[],
  probe: number,
  budget: number,
): Promise<number> => {
  let remaining = budget;
  let cursor: string | undefined;
  let firstPage = true;

  while (
    remaining > 0 &&
    (!pass.appliesRepairs || pass.remainingRepairs() > 0)
  ) {
    const pageStartCursor = cursor;
    const page = await orm.listTextIndexDocuments({
      cursor,
      ...(firstPage ? { probe } : {}),
      limit: pass.pageLimit(remaining),
    });

    if (!page || page.documents.length === 0) {
      break;
    }

    pass.textDocumentsProcessedCount += page.documents.length;
    remaining -= page.documents.length;
    await auditTextDocuments(orm, store, pass, descriptors, page.documents);

    if (!page.cursor || page.cursor === pageStartCursor) {
      break;
    }

    cursor = page.cursor;
    firstPage = false;
  }

  return budget - remaining;
};

/** Sample structured and text keyspaces after deterministic sweep work. */
export const probeIndexDocuments = async (
  orm: IndexAuditORM,
  store: HealthStore,
  pass: AuditPass,
  descriptors: TypeInfoORMIndexMaintenanceTypeDescriptor[],
  options: Pick<
    Required<TypeInfoORMHealthMonitorOptions>,
    "indexProbeCount" | "maxProbeIndexDocumentsPerRun" | "random"
  >,
): Promise<void> => {
  // Preserve deterministic sweep progress before opportunistic probes.
  let remainingProbeBudget = options.maxProbeIndexDocumentsPerRun;
  for (
    let probeIndex = 0;
    probeIndex < options.indexProbeCount &&
    remainingProbeBudget > 0 &&
    !pass.repairDeferred;
    probeIndex += 1
  ) {
    const randomValue = options.random();
    const probe =
      typeof randomValue === "number" && Number.isFinite(randomValue)
        ? Math.max(0, Math.min(0.9999999999999999, randomValue))
        : 0;
    const probesRemaining = options.indexProbeCount - probeIndex;
    const probeBudget = Math.max(
      1,
      Math.floor(remainingProbeBudget / probesRemaining),
    );
    let structuredUsed = 0;
    let textUsed = 0;

    if (probeIndex % 2 === 0) {
      structuredUsed = await runStructuredProbe(
        orm,
        store,
        pass,
        descriptors,
        probe,
        probeBudget,
      );
      textUsed = await runTextProbe(
        orm,
        store,
        pass,
        descriptors,
        probe,
        Math.max(0, probeBudget - structuredUsed),
      );
    } else {
      textUsed = await runTextProbe(
        orm,
        store,
        pass,
        descriptors,
        probe,
        probeBudget,
      );
      structuredUsed = await runStructuredProbe(
        orm,
        store,
        pass,
        descriptors,
        probe,
        Math.max(0, probeBudget - textUsed),
      );
    }

    remainingProbeBudget -= structuredUsed + textUsed;
  }
};
