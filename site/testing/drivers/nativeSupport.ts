import { cleanupFixture } from "./fixtureCleanup";
/** IAM-only direct Lambda support. HTTP request bodies cannot select this entrypoint. */
import { TypeInfoORMService } from "../../../src/api/ORM/TypeInfoORMService";
import { DEMO_ORM_CONFIG } from "../../api/routeMap";
import { ddbClient } from "../../api/ddbClient";
import { relationalBackend } from "../../api/indexing";
import { encodeRelationEntityId } from "../../../src/api/Indexing/rel/entityIdentity";
import { canonicalRelationName } from "../../../src/api/Indexing/rel/relationIdentity";
import {
  relationAuthorityKey,
  relationLocatorKey,
} from "../../../src/api/Indexing/rel/RelationalIndexBackend";
import { fixtureManifest, LIVE_LIMITS, ownershipEvidence } from "../fixtures";
import { equal, rejects, ConfirmationReport } from "../report";
import { confirmFile, cleanupFile } from "./fileConfirmation";
import { ScopedHealthStore } from "./scopedHealthStore";
import { confirmScopedHealth } from "../scopedHealth";
import {
  mappedScalarScenario,
  rootFirstScalarScenario,
  planChangeScenario,
} from "../advancedScenarios";
import {
  FixtureStorage,
  MeasuredDemoDriver,
  measureNative,
} from "./fixtureStorage";

import type { SupportRequest } from "../privateEvent";
/** Execute one fixed action at an exact inventory position; clock injection is local-test-only. */
export async function handlePrivateSupport(
  event: SupportRequest,
  revision: string,
  now: () => number = Date.now,
) {
  const request = event.voltraLiveE2E;
  if (request.revision !== revision || !/^[a-f0-9]{40}$/.test(revision))
    throw new Error("READINESS_REVISION_MISMATCH");
  const m = fixtureManifest(request.run),
    storage = new FixtureStorage(ddbClient);
  const config = {
    ...DEMO_ORM_CONFIG,
    observability: undefined,
    getDriver: (type: string) => {
      const info = DEMO_ORM_CONFIG.typeInfoMap[type];
      if (!info?.primaryField || !process.env[`TABLE_${type.toUpperCase()}`])
        throw new Error("READINESS_MISSING_TABLE");
      return new MeasuredDemoDriver(
        process.env[`TABLE_${type.toUpperCase()}`]!,
        info.primaryField,
        ddbClient,
      );
    },
  };
  const orm = new TypeInfoORMService(config);
  if (
    ![
      "seed",
      "edges",
      "cleanup",
      "diagnostics",
      "absence",
      "negativeEvidence",
    ].includes(request.action)
  )
    throw new Error("INVALID_TEST_ACTION");
  const start = request.start ?? 0;
  if (!Number.isInteger(start) || start < 0 || start >= LIVE_LIMITS.fixtures)
    throw new Error("INVALID_TEST_POSITION");
  return measureNative(
    ddbClient,
    request.action === "diagnostics" ? 12000 : 2000,
    async (work) => {
      const batchStarted = now();
      const canContinue = (n: number) =>
        n === 0 ||
        (now() - batchStarted < LIVE_LIMITS.batchMs && work.requests < 1600);
      if (request.action === "negativeEvidence") {
        for (
          let position = m.rows.length;
          position < m.mutations.length;
          position++
        ) {
          const row = m.mutations[position];
          if (!(await storage.reserved(row, m.run, revision, position)))
            throw new Error("UNRESERVED_MUTATION_TARGET");
          if (await storage.read(row))
            throw new Error("NEGATIVE_MUTATION_PERSISTED");
        }
        const key = {
          from: encodeRelationEntityId("CommunityMember", m.id("a")),
          to: encodeRelationEntityId("CommunityMember", m.id("a!")),
          relation: canonicalRelationName("CommunityMember", "sealedFriends"),
        };
        const state = await relationalBackend.readRecord!(
          relationAuthorityKey(key, false),
        );
        if (state?.active || state?.pending)
          throw new Error("DENIED_RELATIONSHIP_MUTATION_PERSISTED");
        return { absent: true };
      }
      if (request.action === "absence") {
        const row = m.mutations[start];
        if (!row || !(await storage.reserved(row, m.run, revision, start)))
          throw new Error("UNRESERVED_MUTATION_TARGET");
        if (await storage.read(row))
          throw new Error("MUTATION_TARGET_NOT_ABSENT");
        return { absent: true };
      }
      if (request.action === "seed") {
        if (start === 0)
          for (let n = m.rows.length; n < m.mutations.length; n++)
            await storage.reserve(m.mutations[n], m.run, revision, n);
        const batch = m.rows.slice(
          start,
          Math.min(
            start + LIVE_LIMITS.seedBatch,
            start < 20 ? 20 : m.rows.length,
          ),
        );
        let count = 0;
        for (const row of batch) {
          if (!canContinue(count)) break;
          await storage.reserve(row, m.run, revision, start + count);
          await storage.seed(row);
          await orm.indexItemIndexes(row.type, row.item);
          count++;
        }
        return {
          count,
          next: start + count < m.rows.length ? start + count : undefined,
        };
      }
      if (request.action === "edges") {
        const batch = m.edges.slice(start, start + LIVE_LIMITS.edgeBatch);
        let count = 0;
        for (const edge of batch) {
          if (!canContinue(count)) break;
          const target =
            config.typeInfoMap[edge.fromTypeName].fields![
              edge.fromTypeFieldName
            ].typeReference!;
          for (const [type, id] of [
            [edge.fromTypeName, edge.fromTypePrimaryFieldValue],
            [target, edge.toTypePrimaryFieldValue],
          ] as const) {
            const row = m.rows.find((r) => r.type === type && r.item.id === id);
            if (!row) throw new Error("EDGE_OUTSIDE_MANIFEST");
            await storage.assertOwned(row);
          }
          await orm.createRelationship(edge);
          count++;
        }
        return {
          count,
          next: start + count < m.edges.length ? start + count : undefined,
        };
      }
      if (request.action === "cleanup") {
        const batch = [...m.mutations]
          .reverse()
          .slice(start, start + LIVE_LIMITS.cleanupBatch);
        const residuals: string[] = [];
        let count = 0;
        for (const row of batch) {
          if (!canContinue(count)) break;
          try {
            await cleanupFixture(
              config,
              storage,
              m,
              revision,
              row,
              m.mutations.length - 1 - start - count,
            );
          } catch (error) {
            residuals.push(
              `position=${start + count}:${error instanceof Error ? error.message : "unknown"}`,
            );
          }
          count++;
        }
        if (start === 0) {
          try {
            await (await new ScopedHealthStore(m.run).load()).cleanup();
          } catch (error) {
            residuals.push(
              `health-cleanup-failed:${m.run}:${error instanceof Error ? error.message : "unknown"}`,
            );
          }
          try {
            await cleanupFile(m.run);
          } catch {
            residuals.push(
              `file-cleanup-failed:${m.run}/files/confirmation.txt`,
            );
          }
        }
        return {
          count,
          residuals,
          next: start + count < m.mutations.length ? start + count : undefined,
        };
      }
      const report = new ConfirmationReport(),
        id = m.id;
      let scenarioIndex = 0;
      const scenarios: { group: string; name: string }[] = [];
      const recordScenario = report.scenario.bind(report);
      report.scenario = async (...args) => {
        scenarios.push({ group: args[0], name: args[1] });
        if (scenarioIndex++ === start) await recordScenario(...args);
      };
      const owned = async (type: string, key: string | number) => {
        const row = m.rows.find((r) => r.type === type && r.item.id === key);
        if (!row) throw new Error("OUTSIDE_FIXTURE_MANIFEST");
        await storage.assertOwned(row);
        return row;
      };
      const eq = (fieldName: string, value: any): any => ({
        fieldName,
        operator: "EQUALS",
        value,
      });
      await report.scenario(
        "Performance",
        "selective source-first native scalar expansion",
        "p0,p2,p4 under 100 reads/rows, no scans or writes, despite 520 preceding roots",
        async () => {
          let plan: any;
          const selective = new TypeInfoORMService({
            ...config,
            indexing: {
              ...config.indexing,
              limits: { maxBackendPages: 100, maxSortCandidates: 16 },
              observability: {
                onListRoutingDecision: (e) => {
                  plan = e.plan;
                },
              },
            },
          });
          const before = { ...work };
          const result = await selective.list(
            "CommunityPost",
            {
              criteria: {
                and: [
                  eq("run", m.run),
                  {
                    inQuery: {
                      fieldName: "catalogCode",
                      query: {
                        typeName: "CommunityCatalog",
                        select: "code",
                        criteria: {
                          and: [eq("run", m.run), eq("active", true)],
                        },
                      },
                    },
                  },
                ],
              },
              sortFields: [],
              itemsPerPage: 10,
            },
            ["id"],
          );
          equal(
            result.items.map((i) => i.id),
            ["p0", "p2", "p4"].map(id),
          );
          if (!plan) throw new Error("MISSING_PLANNER_DIAGNOSTICS");
          const observed = {
            reads: work.reads - before.reads,
            writes: work.writes - before.writes,
            scans: work.scans - before.scans,
            rows: work.rows - before.rows,
          };
          equal(observed.writes, 0);
          equal(observed.scans, 0);
          if (observed.rows > 100)
            throw new Error(
              `SELECTIVE_NATIVE_ROWS:${JSON.stringify({ observed, plan, ids: result.items.map((i) => i.id) })}`,
            );
          if (observed.reads > 100)
            throw new Error(`SELECTIVE_NATIVE_READS:${observed.reads}`);
          return { ids: result.items.map((i) => i.id), plan, observed };
        },
      );
      await report.scenario(
        "Performance",
        "inverse definition isolation at a shared endpoint",
        "Only author p1,p3; no scan, <=50 reads despite 40 unrelated editor edges",
        async () => {
          const before = { ...work };
          const result = await orm.list(
            "CommunityPost",
            {
              criteria: {
                and: [
                  eq("run", m.run),
                  {
                    related: {
                      fromTypeName: "CommunityPost",
                      fieldName: "author",
                      direction: "out",
                      item: id("a!"),
                    },
                  },
                ],
              },
              itemsPerPage: 10,
            },
            ["id"],
          );
          equal(
            result.items.map((i) => i.id),
            ["p1", "p3"].map(id),
          );
          equal(work.scans - before.scans, 0);
          equal(work.writes - before.writes, 0);
          if (work.reads - before.reads > 50)
            throw new Error("INVERSE_READ_BUDGET");
          return {
            ids: result.items.map((i) => i.id),
            reads: work.reads - before.reads,
            rows: work.rows - before.rows,
          };
        },
      );
      await report.scenario(
        "Health",
        "damaged mirror and endpoint locator repair",
        "Independent authority repairs exact owned mirror/locator; previews are non-destructive",
        async () => {
          await owned("CommunityPost", id("p2"));
          await owned("CommunityMember", id("a"));
          const edge = {
            from: encodeRelationEntityId("CommunityPost", id("p2")),
            to: encodeRelationEntityId("CommunityMember", id("a")),
            relation: canonicalRelationName("CommunityPost", "author"),
          };
          const state = await relationalBackend.readRecord!(
            relationAuthorityKey(edge, true),
          );
          if (!state?.active) throw new Error("MISSING_OWNED_AUTHORITY");
          const keys = [
            {
              entityId: edge.to,
              relation: edge.relation,
              direction: "in" as const,
              otherId: edge.from,
            },
            relationLocatorKey(edge, true),
          ];
          const findings = [];
          try {
            for (const key of keys) {
              const row = await relationalBackend.readRecord!(key);
              if (!row) throw new Error("MISSING_OWNED_DERIVED_RECORD");
              await storage.removeDerivedRelationship(row);
              const preview = await orm.inspectRelationshipIndexRecord({
                kind: "native",
                record: state,
              });
              if (!preview.issues.length)
                throw new Error("EXPECTED_MIRROR_OR_LOCATOR_FINDING");
              equal(await relationalBackend.readRecord!(key), undefined);
              findings.push(preview.issues);
              await orm.inspectRelationshipIndexRecord(
                { kind: "native", record: state },
                { repair: true },
              );
              const repaired = await relationalBackend.readRecord!(key);
              if (!repaired?.active)
                throw new Error("RELATIONSHIP_REPAIR_FAILED");
            }
            return { findings, authorityVersion: state.authorityVersion };
          } finally {
            await relationalBackend.repairRecord!(state);
          }
        },
      );
      await report.scenario(
        "Queries",
        "canonical rejection of stale text/structured candidates",
        "Injected phantom posting produces no canonical result; restoration preserves p3",
        async () => {
          const row = await owned("CommunityPost", id("p3"));
          try {
            await orm.indexItemIndexes(row.type, {
              ...row.item,
              title: "Phantom witness",
            });
            const result = await orm.list(
              row.type,
              {
                criteria: {
                  and: [
                    eq("run", m.run),
                    {
                      fieldName: "title",
                      operator: "TEXT_EXACT",
                      value: "phantom witness",
                    },
                  ],
                },
                itemsPerPage: 10,
              },
              ["id"],
            );
            equal(result.items, []);
            return { stalePosting: "Phantom witness", actual: [] };
          } finally {
            await orm.reindexStoredItem(row.type, row.item.id);
          }
        },
      );
      await report.scenario(
        "Native sets",
        "mapped scalar projection and root expansion",
        "Mapped exact fields return p0,p2,p4; temporary derived fields removed afterward",
        () => mappedScalarScenario(config, m.run),
      );
      await report.scenario(
        "Native sets",
        "root-first scalar fallback and selective outer AND",
        "No root exact capability; same p0,p2,p4 with native ordered selective roots",
        () => rootFirstScalarScenario(config, m.run),
      );
      await report.scenario(
        "Pagination",
        "logical resume across supported plan changes",
        "p0,p2 then p4 with the same query and a smaller exact-sort bound",
        () => planChangeScenario(config, m.run),
      );
      await report.scenario(
        "Relationships",
        "controlled concurrent single replacement and retry",
        "One final authority; only documented CAS contention failures; sequential retry restores chosen endpoint",
        async () => {
          await owned("CommunityPost", id("p2"));
          await owned("CommunityMember", id("a"));
          await owned("CommunityMember", id("a!"));
          const base = {
            fromTypeName: "CommunityPost",
            fromTypeFieldName: "author",
            fromTypePrimaryFieldValue: id("p2"),
          };
          try {
            const outcomes = await Promise.allSettled(
              ["a", "a!"].map((key) =>
                orm.createRelationship({
                  ...base,
                  toTypePrimaryFieldValue: id(key),
                }),
              ),
            );
            for (const outcome of outcomes)
              if (
                outcome.status === "rejected" &&
                outcome.reason?.message !== "RELATIONSHIP_CONCURRENT_MUTATION"
              )
                throw outcome.reason;
            if (!outcomes.some((o) => o.status === "fulfilled"))
              throw new Error("NO_CONCURRENT_COMMIT");
            await orm.createRelationship({
              ...base,
              toTypePrimaryFieldValue: id("a"),
            });
            const edges = await orm.listRelationships({
              relationshipItemOrigin: base,
              itemsPerPage: 10,
            });
            equal(
              edges.items.map((e) => e.toTypePrimaryFieldValue),
              [id("a")],
            );
            return outcomes.map((o) =>
              o.status === "fulfilled"
                ? "committed"
                : "documented CAS contention",
            );
          } finally {
            await orm.createRelationship({
              ...base,
              toTypePrimaryFieldValue: id("a"),
            });
          }
        },
      );
      await report.scenario(
        "Health",
        "structured/text/identity missing evidence and guarded repair",
        "Preview detects faults without writes; reindex restores all independently known fields",
        async () => {
          const row = await owned("CommunityPost", id("p3"));
          try {
            await orm.removeItemIndexes(row.type, row.item);
            const preview = await orm.verifyStoredItemIndexesForMaintenance(
              row.type,
              row.item.id,
            );
            equal(preview.exists, true);
            equal(preview.consistency, "strong");
            if (
              !preview.issues.some((i) => i.kind === "structuredMissing") ||
              !preview.issues.some((i) => i.kind === "textMissing")
            )
              throw new Error("MISSING_EXPECTED_HEALTH_FINDINGS");
            const again = await orm.verifyStoredItemIndexesForMaintenance(
              row.type,
              row.item.id,
            );
            equal(again.issues, preview.issues);
            const healthStore = await new ScopedHealthStore(m.run).load();
            let health;
            try {
              health = await confirmScopedHealth(
                config,
                healthStore,
                row.type,
                row.item.id,
              );
            } finally {
              await healthStore.cleanup();
            }
            const repaired = await orm.verifyStoredItemIndexesForMaintenance(
              row.type,
              row.item.id,
            );
            equal(repaired.issues, []);
            equal(repaired.unsupportedCapabilities, []);
            return {
              preview: preview.issues,
              health,
              repaired: repaired.issues,
            };
          } finally {
            await orm.reindexStoredItem(row.type, row.item.id);
          }
        },
      );
      await report.scenario(
        "Health",
        "orphan preview/apply and sequential ID reuse",
        "Strong canonical absence; safe index cleanup; no relationship resurrection on reuse",
        async () => {
          const row = await owned("CommunityComment", id("c1"));
          try {
            await storage.removeCanonical(row);
            const verification = await orm.verifyStoredItemForIndexMaintenance(
              row.type,
              row.item.id,
            );
            equal(verification.exists, false);
            equal(verification.consistency, "strong");
            const cleanup = await orm.cleanupOrphanedIndexState(
              row.type,
              row.item.id,
            );
            equal(cleanup.status, "cleaned");
            const beforeDelete = { ...work };
            await orm.delete(row.type, row.item.id); // authoritative incident cleanup precedes reuse
            const deletionWork = {
              reads: work.reads - beforeDelete.reads,
              scans: work.scans - beforeDelete.scans,
              rows: work.rows - beforeDelete.rows,
            };
            equal(deletionWork.scans, 0);
            if (deletionWork.reads > 100)
              throw new Error("ENDPOINT_DELETE_READ_BUDGET");
            await storage.seed(row);
            await orm.indexItemIndexes(row.type, row.item);
            const edges = await orm.listRelationships({
              relationshipItemOrigin: {
                fromTypeName: row.type,
                fromTypeFieldName: "author",
                fromTypePrimaryFieldValue: row.item.id,
              },
              itemsPerPage: 10,
            });
            equal(edges.items, []);
            for (const edge of m.edges.filter(
              (e) =>
                (e.fromTypeName === row.type &&
                  e.fromTypePrimaryFieldValue === row.item.id) ||
                (config.typeInfoMap[e.fromTypeName].fields![e.fromTypeFieldName]
                  .typeReference === row.type &&
                  e.toTypePrimaryFieldValue === row.item.id),
            ))
              await orm.createRelationship(edge);
            return {
              cleanup: cleanup.status,
              deletionWork,
              reused: row.item.id,
              relationships: [],
            };
          } finally {
            if (!(await storage.read(row))) {
              await storage.seed(row);
              await orm.indexItemIndexes(row.type, row.item);
            }
          }
        },
      );
      await report.scenario(
        "Health",
        "authority preview, invalidation and non-resurrection",
        "Exact authority inspection; tombstone cannot be revived by old observed evidence",
        async () => {
          await owned("CommunityPost", id("p2"));
          await owned("CommunityMember", id("a"));
          const edge = {
            from: encodeRelationEntityId("CommunityPost", id("p2")),
            to: encodeRelationEntityId("CommunityMember", id("a")),
            relation: canonicalRelationName("CommunityPost", "author"),
          };
          const state = await relationalBackend.readRecord!(
            relationAuthorityKey(edge, true),
          );
          if (!state?.active) throw new Error("MISSING_OWNED_AUTHORITY");
          equal(await relationalBackend.inspectRecord!(state), []);
          await relationalBackend.removeEdge(edge);
          const staleRepair = await relationalBackend.repairRecord!(state);
          equal(await relationalBackend.hasEdge(edge, { single: true }), false);
          await orm.createRelationship({
            fromTypeName: "CommunityPost",
            fromTypeFieldName: "author",
            fromTypePrimaryFieldValue: id("p2"),
            toTypePrimaryFieldValue: id("a"),
          });
          return { staleRepair, membership: false, tombstoneRetained: true };
        },
      );
      await report.scenario(
        "Health",
        "guarded old/new relationship schema evidence",
        "Preview reports drift; no apply without schema permission; guarded invalidation never revives old authority",
        async () => {
          await owned("CommunityPost", id("p2"));
          await owned("CommunityMember", id("a"));
          const map = structuredClone(config.typeInfoMap);
          delete map.CommunityPost.fields!.author;
          const drift = new TypeInfoORMService({ ...config, typeInfoMap: map });
          const previousDescriptors = orm.getIndexMaintenanceTypeDescriptors();
          const edge = {
            from: encodeRelationEntityId("CommunityPost", id("p2")),
            to: encodeRelationEntityId("CommunityMember", id("a")),
            relation: canonicalRelationName("CommunityPost", "author"),
          };
          const state = await relationalBackend.readRecord!(
            relationAuthorityKey(edge, true),
          );
          if (!state?.active) throw new Error("MISSING_AUTHORITY");
          try {
            const preview = await drift.inspectRelationshipIndexRecord(
              { kind: "native", record: state },
              { previousDescriptors },
            );
            if (!preview.issues.includes("relationshipSchemaDrift"))
              throw new Error("MISSING_SCHEMA_DRIFT_FINDING");
            await drift.inspectRelationshipIndexRecord(
              { kind: "native", record: state },
              { previousDescriptors, repair: true },
            );
            equal(
              await relationalBackend.hasEdge(edge, { single: true }),
              true,
            );
            await drift.inspectRelationshipIndexRecord(
              { kind: "native", record: state },
              { previousDescriptors, repair: true, allowSchemaRepair: true },
            );
            equal(
              await relationalBackend.hasEdge(edge, { single: true }),
              false,
            );
            await relationalBackend.repairRecord!(state);
            equal(
              await relationalBackend.hasEdge(edge, { single: true }),
              false,
            );
            return {
              issues: preview.issues,
              explicitSchemaApplyRequired: true,
              obsoleteAuthorityRevived: false,
            };
          } finally {
            await orm.createRelationship({
              fromTypeName: "CommunityPost",
              fromTypeFieldName: "author",
              fromTypePrimaryFieldValue: id("p2"),
              toTypePrimaryFieldValue: id("a"),
            });
          }
        },
      );
      await report.scenario(
        "Restrictions",
        "implicit identity and relationship denial before native IO",
        "Nested NOT/OR and relationship fields fail with QUERY_FIELD_ACCESS_DENIED and zero IO",
        async () => {
          const map = structuredClone(config.typeInfoMap);
          map.CommunityMember.fields!.id.tags = {
            primaryField: true,
            deniedOperations: { READ: true },
          };
          const restricted = new TypeInfoORMService({
            ...config,
            typeInfoMap: map,
          });
          const before = { ...work };
          await rejects(
            () =>
              restricted.list(
                "CommunityMember",
                { criteria: { not: eq("active", false) } },
                ["displayName"],
              ),
            "QUERY_FIELD_ACCESS_DENIED",
          );
          await rejects(
            () =>
              restricted.list(
                "CommunityPost",
                {
                  criteria: {
                    or: [
                      eq("id", id("p0")),
                      {
                        related: {
                          fromTypeName: "CommunityPost",
                          fieldName: "author",
                          direction: "out",
                          item: id("a"),
                        },
                      },
                    ],
                  },
                },
                ["id"],
              ),
            "QUERY_FIELD_ACCESS_DENIED",
          );
          equal(work.requests, before.requests);
          return { nativeRequests: 0 };
        },
      );
      await report.scenario(
        "Budgets",
        "live shared native read cap",
        "Explicit INDEX_QUERY_BUDGET_EXCEEDED; never a partial successful page",
        async () => {
          const limited = new TypeInfoORMService({
            ...config,
            indexing: {
              ...config.indexing,
              limits: { maxBackendPages: 1, maxCandidates: 1 },
            },
          });
          return rejects(
            () =>
              limited.list(
                "CommunityPost",
                { criteria: eq("run", m.run), itemsPerPage: 10 },
                ["id"],
              ),
            "INDEX_QUERY_BUDGET_EXCEEDED",
          );
        },
      );
      await report.scenario(
        "Integration",
        "existing S3 file driver upload/download/delete",
        "Exact synthetic body, conditional upload, finally cleanup in existing bucket",
        () => confirmFile(m.run),
      );
      return {
        results: report.results,
        scenarios,
        next: start + 1 < scenarioIndex ? start + 1 : undefined,
      };
    },
  );
}
