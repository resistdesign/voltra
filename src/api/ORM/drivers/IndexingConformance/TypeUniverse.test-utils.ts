import { ComparisonOperators } from "../../../../common/SearchTypes";
import { FullTextMemoryBackend } from "../InMemoryDataItemDBDriver/Indexing/FullTextMemoryBackend";
import { FullTextDdbBackend } from "../DynamoDBDataItemDBDriver/Indexing/FullTextDdbBackend";
import { FullTextS3Backend } from "../S3FileItemDBDriver/Indexing/FullTextS3Backend";
import { qualifyIndexField } from "../../../Indexing/fieldQualification";
import { buildStructuredRangeItem } from "../../../Indexing/structured/StructuredIndexRecords";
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
      text: new FullTextMemoryBackend(),
      reader: memory,
      writer: memory,
      erase: async (collection: string, key: { pk: string; sk: string }) => {
        (memory as any).delete(key);
      },
    },
    {
      text: new FullTextDdbBackend({
        client,
        table: { tableName: "Universe" },
      }),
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
      text: new FullTextS3Backend({ store }),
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
      Other: {
        primaryField: "id",
        fields: {
          id: scalar,
          name: { ...scalar, tags: { indexed: { exact: true, text: true } } },
          rank: {
            ...scalar,
            type: "number",
            tags: { indexed: { range: true } },
          },
          tags: {
            ...scalar,
            array: true,
            tags: { indexed: { membership: true } },
          },
        },
      },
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
        backend: {
          values: variant.reader,
          valueWriter: variant.writer,
          text: variant.text,
        },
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
    await service().create("Other", {
      id: "1",
      name: "other",
      rank: 2,
      tags: ["shared"],
    });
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
    // Reproduce a completely absent identity partition alongside partial damage.
    await variant.erase(
      "structured-term",
      buildStructuredTermItem(typeIdentityField("Other"), true, "eq", "1"),
    );
    const beforeHeal = await service().list("Other", { itemsPerPage: 1 }, [
      "id",
    ]);
    await healthStore.putRecord("health:index-schema:baseline", {
      kind: "checkpoint",
      status: "complete",
      data: { signature: "historical", descriptors: [] },
    });
    const monitor = () =>
      new TypeInfoORMHealthMonitor({
        orm: service(),
        store: healthStore,
        maxIndexDocumentsPerRun: 3000,
        maxCanonicalItemsPerRun: 3000,
        maxRepairsPerRun: 1,
      });
    const canonicalBefore = await drivers.Other.readItem("1");
    let repairs = 0;
    for (let pass = 0; pass < 24 && repairs < 2; pass++) {
      const apply = await monitor().repair();
      repairs += apply.reindexedItemCount;
      if (pass === 0) await monitor().preview();
    }
    const afterHeal = await service().list("Other", { itemsPerPage: 1 }, [
      "id",
    ]);
    const healthRepaired = repairs === 2;
    const absentPartitionRecovered =
      beforeHeal.items.length === 0 &&
      afterHeal.items.length === 1 &&
      afterHeal.items[0].id === "1" &&
      JSON.stringify(canonicalBefore) ===
        JSON.stringify(await drivers.Other.readItem("1"));
    const repaired = await variant.reader.terms.has!(
      typeIdentityField("Plain"),
      "eq",
      true,
      target,
    );
    // Healthy mirrors conceal missing physical exact, range, membership and text entries.
    const nameField = qualifyIndexField("Other", "name");
    const rankField = qualifyIndexField("Other", "rank");
    const tagsField = qualifyIndexField("Other", "tags");
    await variant.erase(
      "structured-term",
      buildStructuredTermItem(nameField, "other", "eq", "1"),
    );
    await variant.erase(
      "structured-range",
      buildStructuredRangeItem(rankField, 2, "1"),
    );
    await variant.erase(
      "structured-term",
      buildStructuredTermItem(tagsField, "shared", "contains", "1"),
    );
    await variant.text.removeExactPositions("other", nameField, "1");
    const postingIssues = await service().verifyStoredItemIndexesForMaintenance(
      "Other",
      "1",
    );
    // Finish the interrupted sweep and start another after the newly injected damage.
    for (let pass = 0; pass < 6; pass++) {
      await monitor().repair();
      if (
        (await service().verifyStoredItemIndexesForMaintenance("Other", "1"))
          .issues.length === 0
      )
        break;
    }
    const postingIntegrity =
      postingIssues.issues.some(({ kind }) => kind === "structuredMissing") &&
      postingIssues.issues.some(({ kind }) => kind === "textMismatch") &&
      (await service().verifyStoredItemIndexesForMaintenance("Other", "1"))
        .issues.length === 0 &&
      JSON.stringify(
        await variant.text.loadExactPositions("other", nameField, "1"),
      ) === "[0]";
    await service().create("Other", {
      id: "z",
      name: "other",
      rank: 1,
      tags: ["shared"],
    });
    await service().create("Other", {
      id: "excluded",
      name: "else",
      rank: 3,
      tags: ["private"],
    });
    const filter: Parameters<TypeInfoORMService["list"]>[1] = {
      itemsPerPage: 1,
      sortFields: [{ field: "rank" }],
      criteria: {
        and: [
          {
            fieldName: "name",
            operator: ComparisonOperators.EQUALS,
            value: "other",
          },
          {
            fieldName: "tags",
            operator: ComparisonOperators.CONTAINS,
            value: "shared",
          },
        ],
      },
    };
    const textMatches = await service().list(
      "Other",
      {
        itemsPerPage: 4,
        criteria: {
          fieldName: "name",
          operator: ComparisonOperators.TEXT_EXACT,
          value: "other",
        },
      },
      ["id"],
    );
    const textQueryIntegrity =
      JSON.stringify(textMatches.items.map((item) => item.id)) === '["1","z"]';
    const filterFirst = await service().list("Other", filter, ["id"]);
    const filterSecond = await service().list(
      "Other",
      { ...filter, cursor: filterFirst.cursor },
      ["id"],
    );
    const filterPageIntegrity =
      filterFirst.items[0]?.id === "z" &&
      !!filterFirst.cursor &&
      filterSecond.items[0]?.id === "1" &&
      !filterSecond.cursor;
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
      absentPartitionRecovered,
      postingIntegrity,
      filterPageIntegrity,
      textQueryIntegrity,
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
