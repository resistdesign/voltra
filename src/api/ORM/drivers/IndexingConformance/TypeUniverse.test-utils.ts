import { ItemRelationshipInfoIdentifyingKeys } from "../../../../common/ItemRelationshipInfoTypes";
import { TypeInfoORMHealthMonitor } from "../../../../health/TypeInfoORMHealthMonitor";
import { DriverHealthStore } from "../../../../health/DriverHealthStore";
import { TypeInfoORMService } from "../../TypeInfoORMService";
import { InMemoryDataItemDBDriver } from "../InMemoryDataItemDBDriver";
import { InMemoryItemRelationshipDBDriver } from "../InMemoryItemRelationshipDBDriver";
import { StructuredInMemoryBackend } from "../InMemoryDataItemDBDriver/Indexing/StructuredInMemoryBackend";
import { StructuredDdbBackend } from "../DynamoDBDataItemDBDriver/Indexing/StructuredDdbBackend";
import { InMemoryDynamoQueryClient } from "../DynamoDBDataItemDBDriver/Indexing/InMemoryDynamoQueryClient.test-utils";
import { StructuredS3Backend } from "../S3FileItemDBDriver/Indexing/StructuredS3Backend";
import { S3IndexRecordStore } from "../S3FileItemDBDriver/Indexing/S3IndexRecordStore";
import { InMemoryS3IndexObjectStore } from "../S3FileItemDBDriver/Indexing/S3IndexObjectStore.test-utils";
import { getTypeInfoORMIndexingConfigFromTypeInfoMap } from "../../getTypeInfoORMIndexingConfigFromTypeInfoMap";
import {
  buildStructuredTermItem,
  buildStructuredDocFieldsKey,
} from "../../../Indexing/structured/StructuredIndexRecords";
import { typeIdentityField } from "../../../Indexing/typeIdentity";
import { compareDocId } from "../../../Indexing/docId";
import type { TypeInfoMap } from "../../../../common/TypeParsing/TypeInfo";

/** Complete ordinary identity membership: no indexed application fields or app index knobs. */
export const runTypeUniverseConformance = async () => {
  const memory = new StructuredInMemoryBackend(),
    client = new InMemoryDynamoQueryClient(),
    store = new InMemoryS3IndexObjectStore();
  const ddb = new StructuredDdbBackend({
      client,
      table: { tableName: "Universe" },
    }),
    s3 = new StructuredS3Backend({ store });
  const variants = [
    {
      reader: memory,
      writer: memory,
      erase: async (collection: string, key: { pk: string; sk: string }) => {
        (memory as any).records.delete(JSON.stringify([key.pk, key.sk]));
      },
    },
    {
      reader: ddb.reader,
      writer: ddb.writer,
      erase: async (_collection: string, key: { pk: string; sk: string }) => {
        await client.batchWriteItem({
          RequestItems: {
            Universe: [{ DeleteRequest: { Key: { pk: key.pk, sk: key.sk } } }],
          },
        });
      },
    },
    {
      reader: s3.reader,
      writer: s3.writer,
      erase: async (collection: string, key: { pk: string; sk: string }) => {
        await new S3IndexRecordStore(store).delete(collection, key);
      },
    },
  ];
  const results: unknown[] = [];
  for (const variant of variants) {
    const scalar = {
      type: "string" as const,
      array: false,
      readonly: false,
      optional: false,
    };
    const map: TypeInfoMap = {
      Plain: {
        primaryField: "id",
        fields: { id: { ...scalar, type: "string" }, name: scalar },
      },
      Other: { primaryField: "id", fields: { id: scalar, name: scalar } },
    };
    map.Numeric = {
      primaryField: "id",
      fields: { id: { ...scalar, type: "number" }, name: scalar },
    };
    const drivers = Object.fromEntries(
      Object.keys(map).map((type) => [
        type,
        new InMemoryDataItemDBDriver<any, "id">({
          tableName: type,
          uniquelyIdentifyingFieldName: "id",
          generateUniqueIdentifier: (item) => item.id,
        }),
      ]),
    );
    const rel = new InMemoryItemRelationshipDBDriver({
      tableName: "relations",
      uniquelyIdentifyingFieldName: ItemRelationshipInfoIdentifyingKeys.id,
    });
    const config = {
      typeInfoMap: map,
      getDriver: (type: string) => drivers[type],
      getRelationshipDriver: () => rel,
      indexing: getTypeInfoORMIndexingConfigFromTypeInfoMap(map, {
        backend: { values: variant.reader, valueWriter: variant.writer },
        limits: { sourcePageSize: 16, maxSortCandidates: 4, maxCandidates: 64 },
      }),
    };
    const service = () => new TypeInfoORMService(config);
    const identities = [
      "1",
      ...Array.from(
        { length: 999 },
        (_, i) => `item${String(i).padStart(4, "0")}`,
      ),
    ].sort(compareDocId);
    for (const id of [...identities].reverse())
      await service().create("Plain", { id, name: "value" });
    await service().create("Other", { id: "1", name: "other" });
    await service().create("Numeric", { id: 1, name: "number" });
    let reads = 0,
      scans = 0,
      canonicalBatches = 0;
    const batchRead = drivers.Plain.readItems;
    drivers.Plain.readItems = async (...args) => {
      canonicalBatches++;
      return batchRead(...args);
    };
    const query = variant.reader.terms.query;
    variant.reader.terms.query = async (...args) => {
      reads++;
      return query(...args);
    };
    const enumerate = variant.reader.documents!.list!;
    variant.reader.documents!.list = async (...args) => {
      scans++;
      return enumerate(...args);
    };
    const ids: unknown[] = [];
    let cursor: string | undefined;
    let maxReads = 0;
    let pages = 0;
    do {
      const before = reads,
        batchesBefore = canonicalBatches;
      const page = await service().list("Plain", { itemsPerPage: 10, cursor }, [
        "id",
      ]);
      ids.push(...page.items.map((item) => item.id));
      cursor = page.cursor;
      maxReads = Math.max(maxReads, reads - before);
      if (canonicalBatches - batchesBefore > 1)
        throw new Error(
          "Default page reread a prior boundary or repeated canonical hydration.",
        );
      if (++pages > 110)
        throw new Error("Identity traversal did not terminate");
    } while (cursor);
    const defaultBounded = maxReads <= 2 && scans === 0;
    await service().update("Plain", {
      id: "upsert",
      name: "created by update",
    });
    const afterUpsert = await variant.reader.terms.has!(
      typeIdentityField("Plain"),
      "eq",
      true,
      "upsert",
    );
    await service().update("Plain", { id: "upsert", name: "updated" });
    const afterUpdate = await variant.reader.terms.has!(
      typeIdentityField("Plain"),
      "eq",
      true,
      "upsert",
    );
    await service().delete("Plain", "upsert");
    const upsertLifecycle =
      afterUpsert &&
      afterUpdate &&
      !(await variant.reader.terms.has!(
        typeIdentityField("Plain"),
        "eq",
        true,
        "upsert",
      ));
    const other = await service().list("Other", { itemsPerPage: 10 }, ["id"]);
    const numeric = await service().list("Numeric", { itemsPerPage: 10 }, [
      "id",
    ]);
    // A position survives deletion of the previously emitted canonical record.
    const first = await service().list("Plain", { itemsPerPage: 1 }, ["id"]);
    await service().delete("Plain", first.items[0].id);
    const afterDelete = await service().list(
      "Plain",
      { itemsPerPage: 1, cursor: first.cursor },
      ["id"],
    );
    const target = identities[10];
    await variant.erase(
      "structured-term",
      buildStructuredTermItem(typeIdentityField("Plain"), true, "eq", target),
    );
    const missing = await service().verifyStoredItemIndexesForMaintenance(
      "Plain",
      target,
    );
    // Reindex repairs a partial derived write even when the mirror already claims membership.
    let healthCounter = 0;
    const healthStore = new DriverHealthStore(
      new InMemoryDataItemDBDriver<any, "id">({
        tableName: "Health",
        uniquelyIdentifyingFieldName: "id",
        generateUniqueIdentifier: () => `health${++healthCounter}`,
      }),
    );
    const monitor = new TypeInfoORMHealthMonitor({
      orm: service(),
      store: healthStore,
      maxIndexDocumentsPerRun: 3000,
      maxCanonicalItemsPerRun: 3000,
      maxRepairsPerRun: 10,
    });
    let healthRepaired = false;
    for (let tick = 0; tick < 30; tick++) {
      const result = await monitor.repair();
      healthRepaired ||= result.reindexedItemCount > 0;
      if (
        await variant.reader.terms.has!(
          typeIdentityField("Plain"),
          "eq",
          true,
          target,
        )
      )
        break;
    }
    const repaired = await variant.reader.terms.has!(
      typeIdentityField("Plain"),
      "eq",
      true,
      target,
    );
    await variant.writer.write("ghost", {}, { typeName: "Plain" });
    await variant.erase(
      "structured-document",
      buildStructuredDocFieldsKey("ghost", "Plain"),
    );
    let found = false;
    let maintenanceCursor: string | undefined;
    let maintenancePages = 0;
    do {
      const page = await service().listStructuredIndexDocuments({
        limit: 128,
        cursor: maintenanceCursor,
      });
      found ||= !!page?.documents.some((doc) => doc.docId === "ghost");
      maintenanceCursor = page?.cursor;
      if (++maintenancePages > 30)
        throw new Error("Membership maintenance did not terminate");
    } while (maintenanceCursor);
    // Existing Health preview/apply safety, canonical strong read and post-cleanup checks.
    const cleanup = await service().cleanupOrphanedIndexState("Plain", "ghost");
    const removed = !(await variant.reader.terms.has!(
      typeIdentityField("Plain"),
      "eq",
      true,
      "ghost",
    ));
    const implementation =
      variant.writer === memory ? (memory as any).indexWriter : variant.writer;
    const dependencies = (implementation as any).dependencies;
    const originalWrite = dependencies.writeDerivedEntries;
    let fail = true;
    dependencies.writeDerivedEntries = async function (mutation: unknown) {
      if (fail) {
        fail = false;
        throw new Error("Injected derived write failure");
      }
      return originalWrite.call(this, mutation);
    };
    let partialFailed = false;
    try {
      await service().create("Plain", { id: "partial", name: "recover" });
    } catch {
      partialFailed = true;
    }
    await service().reindexStoredItem("Plain", "partial");
    dependencies.writeDerivedEntries = originalWrite;
    const partialRecovered =
      partialFailed &&
      (await variant.reader.terms.has!(
        typeIdentityField("Plain"),
        "eq",
        true,
        "partial",
      ));
    results.push({
      total: ids.length,
      exact: JSON.stringify(ids) === JSON.stringify(identities),
      unique: new Set(ids).size,
      defaultBounded,
      upsertLifecycle,
      typeIsolation:
        other.items.length === 1 &&
        other.items[0].id === "1" &&
        numeric.items[0].id === 1,
      deletedBoundaryResumes: afterDelete.items[0].id === identities[1],
      missingDetected: missing.issues.some(
        (issue) => issue.kind === "structuredMissing",
      ),
      healthRepaired,
      repaired,
      orphanDiscovered: found,
      orphanRemoved: removed && cleanup.status === "cleaned",
      partialRecovered,
    });
  }
  return {
    memory: results[0],
    dynamoEqual: JSON.stringify(results[0]) === JSON.stringify(results[1]),
    s3Equal: JSON.stringify(results[0]) === JSON.stringify(results[2]),
  };
};
