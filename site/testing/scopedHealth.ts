import {
  TypeInfoORMService,
  type TypeInfoORMServiceConfig,
} from "../../src/api/ORM/TypeInfoORMService";
import { TypeInfoORMHealthMonitor } from "../../src/health/TypeInfoORMHealthMonitor";
import type { HealthStore } from "../../src/health/Types";
import { equal } from "./report";

/** Narrow enumeration to one owned canonical row; all inspection/repair remains real Voltra code. */
export async function confirmScopedHealth(
  config: TypeInfoORMServiceConfig,
  store: HealthStore,
  type: string,
  id: string,
) {
  const orm = new TypeInfoORMService(config),
    descriptors = orm
      .getIndexMaintenanceTypeDescriptors()
      .filter((d) => d.typeName === type);
  orm.getIndexMaintenanceTypeDescriptors = () => descriptors;
  // These enumeration seams prevent even preview from walking shared demo evidence.
  orm.listStructuredIndexDocuments = async () => ({ documents: [] });
  orm.listTextIndexDocuments = async () => ({ documents: [] });
  orm.listRelationshipIndexRecords = async () => ({ records: [] });
  orm.inspectStoredTypeIndexesPage = async () => {
    const verified = await orm.verifyStoredItemIndexesForMaintenance(type, id);
    return {
      processedCount: 1,
      unhealthyItems: verified.issues.length
        ? [{ primaryFieldValue: id, issues: verified.issues }]
        : [],
      unsupportedCapabilities: verified.unsupportedCapabilities,
    };
  };
  // Schema reconciliation would require a separate explicitly scoped scenario.
  orm.reconcileStoredTypeIndexesPage = async () => {
    throw new Error("UNEXPECTED_SCHEMA_RECONCILIATION");
  };
  const monitor = new TypeInfoORMHealthMonitor({
    orm,
    store,
    maxIndexDocumentsPerRun: 4,
    indexProbeCount: 0,
    maxCanonicalItemsPerRun: 1,
    maxRepairsPerRun: 1,
    maxSchemaItemsPerRun: 1,
    indexPageSize: 1,
    retentionPageSize: 1,
  });
  const before = await orm.verifyStoredItemIndexesForMaintenance(type, id);
  let preview = await monitor.preview();
  for (let pass = 1; preview.continuation && pass < 4; pass++)
    preview = await monitor.preview();
  if (preview.continuation) throw new Error("SCOPED_HEALTH_PREVIEW_BUDGET");
  equal(
    (await orm.verifyStoredItemIndexesForMaintenance(type, id)).issues,
    before.issues,
  );
  if (!before.issues.length) throw new Error("MISSING_INJECTED_FAULT");
  let apply = await monitor.repair();
  for (let pass = 1; apply.continuation && pass < 4; pass++)
    apply = await monitor.repair();
  if (apply.continuation) throw new Error("SCOPED_HEALTH_APPLY_BUDGET");
  equal((await orm.verifyStoredItemIndexesForMaintenance(type, id)).issues, []);
  return {
    preview: {
      missingIndexFindingCount: preview.missingIndexFindingCount,
      reindexedItemCount: preview.reindexedItemCount,
    },
    apply: { reindexedItemCount: apply.reindexedItemCount },
  };
}
