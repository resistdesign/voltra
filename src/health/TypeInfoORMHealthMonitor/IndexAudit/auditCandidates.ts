import type {
  DocId,
  TextIndexDocumentSnapshot,
} from "../../../api/Indexing/Types";
import type { StructuredDocumentSnapshot } from "../../../api/Indexing/structured/SearchStructured";
import type {
  TypeInfoORMIndexMaintenanceTypeDescriptor,
  TypeInfoORMService,
} from "../../../api/ORM/TypeInfoORMService";
import type { HealthStore } from "../../Types";
import type { AuditPass } from "../AuditPass";
import { compactHealthKeyHash, orphanFindingId } from "../recordKeys";

type CandidateORM = Pick<
  TypeInfoORMService,
  | "verifyStoredItemForIndexMaintenance"
  | "cleanupObsoleteTextIndex"
  | "cleanupOrphanedIndexState"
>;

/** Internal ORM capabilities shared by the deterministic sweep and random probes. */
export type IndexAuditORM = CandidateORM &
  Pick<
    TypeInfoORMService,
    "listStructuredIndexDocuments" | "listTextIndexDocuments"
  >;

type AuditSource = "structured" | "text";

type AuditCandidate = {
  typeName: string;
  docId: DocId;
  source: AuditSource;
  structuredVersion?: number;
  textIndexFields?: string[];
  obsoleteTextField?: string;
};

const auditCandidate = async (
  orm: CandidateORM,
  store: HealthStore,
  pass: AuditPass,
  candidate: AuditCandidate,
): Promise<void> => {
  const verification = await orm.verifyStoredItemForIndexMaintenance(
    candidate.typeName,
    candidate.docId,
  );
  pass.examinedCount += 1;

  if (verification.exists) {
    const field = candidate.obsoleteTextField;
    if (!field) return;
    const strong = verification.consistency === "strong";
    let repaired = false;
    if (strong && pass.appliesRepairs && pass.remainingRepairs() > 0) {
      pass.repairAttemptCount++;
      try {
        repaired = await orm.cleanupObsoleteTextIndex(
          candidate.typeName,
          candidate.docId,
          field,
        );
      } catch {
        // Report the unresolved artifact and retry during a later sweep.
      }
    }
    if (repaired) pass.repairedCount++;
    else pass.suspiciousCount++;
    await store.putRecord(
      `health:finding:obsolete-text:${compactHealthKeyHash(JSON.stringify([field, candidate.docId]))}`,
      {
        kind: "finding",
        status: repaired ? "repaired" : strong ? "confirmed" : "open",
        typeName: candidate.typeName,
        itemId: candidate.docId,
        scope: "obsoleteTextIndex",
        correlationId: pass.runId,
        expiresAt: pass.expiresAt,
        data: { indexField: field },
      },
    );
    return;
  }

  pass.orphanFindingCount += 1;
  const confirmed = verification.consistency === "strong";
  if (confirmed) {
    pass.confirmedOrphanCount += 1;
  }

  await store.putRecord(orphanFindingId(candidate.typeName, candidate.docId), {
    kind: "finding",
    status: confirmed ? "confirmed" : "open",
    typeName: candidate.typeName,
    itemId: candidate.docId,
    scope: "orphanedIndex",
    correlationId: pass.runId,
    expiresAt: pass.expiresAt,
    data: {
      findingType: "orphanedIndex",
      source: candidate.source,
      consistency: verification.consistency,
      ...(candidate.structuredVersion !== undefined
        ? { structuredVersion: candidate.structuredVersion }
        : {}),
    },
  });

  if (!pass.appliesRepairs || !confirmed || pass.remainingRepairs() <= 0) {
    if (pass.appliesRepairs && confirmed && pass.remainingRepairs() <= 0) {
      pass.repairDeferred = true;
    }
    return;
  }

  pass.repairAttemptCount++;
  const cleanup = await orm
    .cleanupOrphanedIndexState(candidate.typeName, candidate.docId, {
      structuredVersion: candidate.structuredVersion,
      textIndexFields: candidate.textIndexFields,
    })
    .catch(() => ({ status: "repairFailed" as const }));

  await store.createRecord({
    kind: "repair",
    status:
      cleanup.status === "cleaned" ||
      cleanup.status === "concurrentCanonicalRestored"
        ? "repaired"
        : "open",
    typeName: candidate.typeName,
    itemId: candidate.docId,
    operation: "orphanedIndexCleanup",
    correlationId: pass.runId,
    expiresAt: pass.expiresAt,
    data: cleanup,
  });

  if (
    cleanup.status === "cleaned" ||
    cleanup.status === "concurrentCanonicalRestored"
  ) {
    pass.repairedCount += 1;
    await store.updateRecord(
      orphanFindingId(candidate.typeName, candidate.docId),
      {
        status: "repaired",
        correlationId: pass.runId,
      },
    );
  } else {
    pass.suspiciousCount += 1;
  }
};

export const auditStructuredDocuments = async (
  orm: CandidateORM,
  store: HealthStore,
  pass: AuditPass,
  descriptors: TypeInfoORMIndexMaintenanceTypeDescriptor[],
  documents: StructuredDocumentSnapshot[],
): Promise<void> => {
  for (const document of documents) {
    const descriptor = descriptors.find(
      (entry) => entry.typeName === document.typeName,
    );
    if (
      descriptor &&
      Object.keys(document.fields).length > 0 &&
      Object.keys(document.fields).every((field) =>
        field.startsWith(descriptor.qualifiedFieldPrefix),
      )
    ) {
      pass.structuredTypeNames.add(descriptor.typeName);
      await auditCandidate(orm, store, pass, {
        typeName: descriptor.typeName,
        docId: document.docId,
        source: "structured",
        structuredVersion: document.version,
      });
    } else if (Object.keys(document.fields).length > 0) {
      pass.suspiciousCount += 1;
      await store.createRecord({
        kind: "finding",
        status: "open",
        itemId: document.docId,
        scope: "unscopedStructuredIndex",
        correlationId: pass.runId,
        expiresAt: pass.expiresAt,
        data: {
          findingType: "unscopedStructuredIndex",
          fieldCount: Object.keys(document.fields).length,
        },
      });
    }
  }
};

export const auditTextDocuments = async (
  orm: CandidateORM,
  store: HealthStore,
  pass: AuditPass,
  descriptors: TypeInfoORMIndexMaintenanceTypeDescriptor[],
  documents: TextIndexDocumentSnapshot[],
): Promise<void> => {
  for (const document of documents) {
    const matches = descriptors.filter((descriptor) =>
      document.indexField.startsWith(descriptor.qualifiedFieldPrefix),
    );
    if (matches.length === 1) {
      const [descriptor] = matches;
      pass.textTypeNames.add(descriptor.typeName);
      await auditCandidate(orm, store, pass, {
        typeName: descriptor.typeName,
        docId: document.docId,
        source: "text",
        textIndexFields: [document.indexField],
        obsoleteTextField: descriptor.textFields.includes(document.indexField)
          ? undefined
          : document.indexField,
      });
    } else {
      pass.suspiciousCount += 1;
      await store.createRecord({
        kind: "finding",
        status: "open",
        itemId: document.docId,
        scope: "unscopedTextIndex",
        correlationId: pass.runId,
        expiresAt: pass.expiresAt,
        data: {
          findingType: "unscopedTextIndex",
          indexField: document.indexField,
        },
      });
    }
  }
};
