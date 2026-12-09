/** Exact test-only recovery. This module is reachable only through the fixed IAM support action. */
import {
  TypeInfoORMService,
  type TypeInfoORMServiceConfig,
} from "../../../src/api/ORM/TypeInfoORMService";
import { normalizeDocId } from "../../../src/api/Indexing/docId";
import { encodeRelationEntityId } from "../../../src/api/Indexing/rel/entityIdentity";
import { canonicalRelationName } from "../../../src/api/Indexing/rel/relationIdentity";
import {
  relationAuthorityKey,
  relationLocatorKey,
} from "../../../src/api/Indexing/rel/RelationalIndexBackend";
import { relationalBackend } from "../../api/indexing";
import { fixtureManifest, ownershipEvidence, type Fixture } from "../fixtures";
import { mappedFixtureORM } from "../advancedScenarios";
import { FixtureStorage } from "./fixtureStorage";

/** Remove one reserved target and verify its known derived artifacts; retain ambiguity as a residual. */
export async function cleanupFixture(
  config: TypeInfoORMServiceConfig,
  storage: FixtureStorage,
  m: ReturnType<typeof fixtureManifest>,
  revision: string,
  row: Fixture,
  position: number,
) {
  const current = await storage.read(row),
    owner = ownershipEvidence(row);
  if (current && current[owner.field] !== owner.value)
    throw new Error(`foreign:${row.type}:${row.item.id}`);
  const reserved = await storage.reserved(row, m.run, revision, position);
  if (!reserved) {
    if (current) throw new Error(`unreserved:${row.type}:${row.item.id}`);
    return; // Interrupted seed or rejected conditional reservation: no evidence authorizes derived deletion.
  }
  const guarded = new TypeInfoORMService({
    ...config,
    getDriver: (type) => {
      const driver = config.getDriver(type);
      if (type === row.type)
        driver.deleteItem = async (id: any) => {
          if (id !== row.item.id) throw new Error("CLEANUP_ID_MISMATCH");
          return storage.deleteSnapshot(row, current);
        };
      return driver;
    },
  });
  // Structured metadata records the physical fields even after an interrupted remapping.
  // Text cleanup is doc+qualified-field based; include both fixed schema variants explicitly.
  const mapped = mappedFixtureORM(config);
  const alternate = m.alternateMappings.some(
    (r) => r.type === row.type && r.item.id === row.item.id,
  );

  if (row.type === "CommunityRestricted") {
    // No public CRUD permission is changed. This type has no relationship fields.
    await storage.deleteSnapshot(row, current);
    await guarded.removeItemIndexes(row.type, current ?? row.item);
  } else await guarded.delete(row.type, row.item.id);
  if (alternate) await mapped.removeItemIndexes(row.type, current ?? row.item);
  await storage.reconcilePostings(row, m.run, config, current);
  if (await storage.read(row)) throw new Error("CANONICAL_CLEANUP_RESIDUAL");
  const doc = normalizeDocId(row.item.id, "id"),
    backend = config.indexing!.backend;
  const fields = await backend.values.documents?.get(doc, row.type);
  if (fields && Object.keys(fields).length)
    throw new Error("STRUCTURED_CLEANUP_RESIDUAL");
  const descriptor = guarded
    .getIndexMaintenanceTypeDescriptors()
    .find((d) => d.typeName === row.type)!;
  for (const field of descriptor.textFields) {
    if (!backend.text?.readDocumentIndex)
      throw new Error("TEXT_VERIFICATION_UNSUPPORTED");
    if (await backend.text.readDocumentIndex(doc, field))
      throw new Error("TEXT_CLEANUP_RESIDUAL");
  }
  const candidates = m.mutationEdges;
  for (const edge of candidates) {
    const field =
      config.typeInfoMap[edge.fromTypeName].fields![edge.fromTypeFieldName];
    const target = field.typeReference!;
    if (
      !(
        edge.fromTypeName === row.type &&
        edge.fromTypePrimaryFieldValue === row.item.id
      ) &&
      !(target === row.type && edge.toTypePrimaryFieldValue === row.item.id)
    )
      continue;
    const key = {
      from: encodeRelationEntityId(
        edge.fromTypeName,
        edge.fromTypePrimaryFieldValue,
      ),
      to: encodeRelationEntityId(target, edge.toTypePrimaryFieldValue),
      relation: canonicalRelationName(
        edge.fromTypeName,
        edge.fromTypeFieldName,
      ),
    };
    const single = !field.array;
    const authorityKey = relationAuthorityKey(key, single);
    const authority = await relationalBackend.readRecord!(authorityKey);
    // Recovery knows deliberate lost-locator destinations independently of query mirrors.
    // Cancel only an exact observed authority, after proving both endpoints are reserved and unconflicted.
    if (
      authority &&
      ((authority.active && authority.to === key.to) ||
        authority.pending?.to === key.to)
    ) {
      for (const [type, id] of [
        [edge.fromTypeName, edge.fromTypePrimaryFieldValue],
        [target, edge.toTypePrimaryFieldValue],
      ] as const) {
        const index = m.mutations.findIndex(
            (r) => r.type === type && r.item.id === id,
          ),
          endpoint = m.mutations[index];
        if (!endpoint) throw new Error("UNKNOWN_RELATIONSHIP_ENDPOINT");
        const stored = await storage.read(endpoint),
          evidence = ownershipEvidence(endpoint);
        if (stored && stored[evidence.field] !== evidence.value)
          throw new Error("FOREIGN_RELATIONSHIP_ENDPOINT");
        if (!(await storage.reserved(endpoint, m.run, revision, index)))
          throw new Error("UNRESERVED_RELATIONSHIP_ENDPOINT");
      }
      if (authority.pending && authority.pending.to !== key.to)
        throw new Error("UNKNOWN_PENDING_RELATIONSHIP");
      if (!(await relationalBackend.invalidateRecord!(authority)))
        throw new Error("CHANGED_RELATIONSHIP_AUTHORITY");
    }
    for (const physical of [
      relationAuthorityKey(key, single),
      relationLocatorKey(key, single),
      {
        entityId: key.from,
        relation: key.relation,
        direction: "out" as const,
        otherId: key.to,
      },
      {
        entityId: key.to,
        relation: key.relation,
        direction: "in" as const,
        otherId: key.from,
      },
    ]) {
      const record = await relationalBackend.readRecord!(physical);
      const relevant =
        physical.direction !== "state" ||
        (edge.fromTypeName === row.type &&
          edge.fromTypePrimaryFieldValue === row.item.id);
      if (
        (record?.active && (relevant || record.to === key.to)) ||
        (record?.pending && (relevant || record.pending.to === key.to))
      )
        throw new Error("RELATIONSHIP_CLEANUP_RESIDUAL");
    }
  }
  await storage.release(row, m.run, revision, position);
}
