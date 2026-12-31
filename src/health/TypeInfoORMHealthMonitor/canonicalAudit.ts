import { DATA_ITEM_DB_DRIVER_ERRORS } from "../../api/ORM/drivers/common/Types";
import type {
  TypeInfoORMIndexMaintenanceTypeDescriptor,
  TypeInfoORMService,
  TypeInfoORMStoredItemIndexInspection,
} from "../../api/ORM/TypeInfoORMService";
import type { HealthStore } from "../Types";
import type { AuditPass } from "./AuditPass";
import type { AuditCheckpointData } from "./checkpoints";
import {
  inspectionCapabilityFindingId,
  missingIndexFindingId,
} from "./recordKeys";

type CanonicalORM = Pick<
  TypeInfoORMService,
  | "inspectStoredTypeIndexesPage"
  | "verifyStoredItemIndexesForMaintenance"
  | "reindexStoredItem"
>;

const inspectCanonicalItem = async (
  orm: Pick<
    CanonicalORM,
    "verifyStoredItemIndexesForMaintenance" | "reindexStoredItem"
  >,
  store: HealthStore,
  pass: AuditPass,
  typeName: string,
  unhealthy: TypeInfoORMStoredItemIndexInspection,
): Promise<void> => {
  const healthItemId =
    typeof unhealthy.primaryFieldValue === "number"
      ? unhealthy.primaryFieldValue
      : String(unhealthy.primaryFieldValue);
  const currentFindingId = missingIndexFindingId(
    typeName,
    unhealthy.primaryFieldValue,
  );
  const verification = await orm.verifyStoredItemIndexesForMaintenance(
    typeName,
    unhealthy.primaryFieldValue,
  );

  if (!verification.exists) {
    await store.putRecord(currentFindingId, {
      kind: "finding",
      status: "open",
      typeName,
      itemId: healthItemId,
      scope: "canonicalIndexMismatch",
      correlationId: pass.runId,
      expiresAt: pass.expiresAt,
      data: {
        findingType: "canonicalIndexMismatch",
        concurrentCanonicalDelete: true,
      },
    });
    return;
  }

  if (verification.issues.length === 0) {
    const existing = await store.readRecord(currentFindingId);
    if (existing) {
      await store.updateRecord(currentFindingId, {
        status: "dismissed",
        correlationId: pass.runId,
      });
    }
    return;
  }

  pass.missingIndexFindingCount += 1;
  const stronglyConfirmed = verification.consistency === "strong";
  await store.putRecord(currentFindingId, {
    kind: "finding",
    status: stronglyConfirmed ? "confirmed" : "open",
    typeName,
    itemId: healthItemId,
    scope: "canonicalIndexMismatch",
    correlationId: pass.runId,
    expiresAt: pass.expiresAt,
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
    pass.suspiciousCount += 1;
    return;
  }

  if (!pass.appliesRepairs) return;

  pass.repairAttemptCount++;
  try {
    await orm.reindexStoredItem(typeName, unhealthy.primaryFieldValue, {
      repairArtifacts: true,
    });

    const postRepair = await orm.verifyStoredItemIndexesForMaintenance(
      typeName,
      unhealthy.primaryFieldValue,
    );

    if (
      postRepair.exists &&
      postRepair.consistency === "strong" &&
      postRepair.issues.length === 0
    ) {
      pass.reindexedItemCount += 1;
      await store.updateRecord(currentFindingId, {
        status: "repaired",
        correlationId: pass.runId,
        data: {
          findingType: "canonicalIndexMismatch",
          issues: verification.issues,
          consistency: verification.consistency,
          postRepairVerified: true,
        },
      });
    } else {
      pass.suspiciousCount += 1;
      await store.updateRecord(currentFindingId, {
        status: "open",
        correlationId: pass.runId,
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
    if (error?.message === DATA_ITEM_DB_DRIVER_ERRORS.ITEM_NOT_FOUND) {
      await store.updateRecord(currentFindingId, {
        status: "open",
        correlationId: pass.runId,
        data: {
          findingType: "canonicalIndexMismatch",
          issues: verification.issues,
          concurrentCanonicalDelete: true,
        },
      });
      return;
    }

    pass.suspiciousCount++;
    await store.updateRecord(currentFindingId, {
      status: "open",
      correlationId: pass.runId,
      data: {
        findingType: "canonicalIndexMismatch",
        issues: verification.issues,
        repairFailed: true,
      },
    });
  }
};

/** Inspect canonical pages independently of the derived indexes. */
export const auditCanonicalItems = async (
  orm: CanonicalORM,
  store: HealthStore,
  descriptors: TypeInfoORMIndexMaintenanceTypeDescriptor[],
  checkpoint: AuditCheckpointData,
  pass: AuditPass,
  maxCanonicalItemsPerRun: number,
): Promise<void> => {
  if (checkpoint.canonicalComplete) return;

  const typeNames = descriptors
    .filter(
      ({ structuredFields, textFields }) =>
        structuredFields.length || textFields.length,
    )
    .map(({ typeName }) => typeName);
  let remainingCanonicalBudget = maxCanonicalItemsPerRun;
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
    (!pass.appliesRepairs || pass.remainingRepairs() > 0)
  ) {
    const typeName = typeNames[typeIndex];
    const pageStartCursor =
      checkpoint.canonicalTypeName === typeName
        ? checkpoint.canonicalCursor
        : undefined;
    const page = await orm.inspectStoredTypeIndexesPage(typeName, {
      itemsPerPage: pass.pageLimit(remainingCanonicalBudget),
      cursor: pageStartCursor,
    });
    remainingCanonicalBudget -= Math.max(1, page.processedCount);

    for (const capability of page.unsupportedCapabilities) {
      pass.suspiciousCount += 1;
      await store.putRecord(
        inspectionCapabilityFindingId(typeName, capability),
        {
          kind: "finding",
          status: "open",
          typeName,
          scope: "indexInspectionUnsupported",
          correlationId: pass.runId,
          expiresAt: pass.expiresAt,
          data: {
            findingType: "indexInspectionUnsupported",
            capability,
          },
        },
      );
    }

    for (const unhealthy of page.unhealthyItems) {
      await inspectCanonicalItem(orm, store, pass, typeName, unhealthy);
    }

    if (page.cursor && page.cursor === pageStartCursor) {
      pass.suspiciousCount += 1;
      await store.putRecord(
        inspectionCapabilityFindingId(typeName, "structured"),
        {
          kind: "finding",
          status: "open",
          typeName,
          scope: "canonicalAuditNonProgress",
          correlationId: pass.runId,
          expiresAt: pass.expiresAt,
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
};
