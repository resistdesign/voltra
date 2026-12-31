/** Local contract rehearsal only. This adapter is never cloud evidence. */
import { InMemoryDataItemDBDriver } from "../../../src/api/ORM/drivers/InMemoryDataItemDBDriver";
import { StructuredInMemoryBackend } from "../../../src/api/ORM/drivers/InMemoryDataItemDBDriver/Indexing/StructuredInMemoryBackend";
import { FullTextMemoryBackend } from "../../../src/api/ORM/drivers/InMemoryDataItemDBDriver/Indexing/FullTextMemoryBackend";
import { RelationalInMemoryBackend } from "../../../src/api/ORM/drivers/InMemoryDataItemDBDriver/Indexing/RelationalInMemoryBackend";
import { getTypeInfoORMIndexingConfigFromTypeInfoMap } from "../../../src/api/ORM/getTypeInfoORMIndexingConfigFromTypeInfoMap";
import { TypeInfoORMService } from "../../../src/api/ORM/TypeInfoORMService";
import { DemoCollectionTypeInfoMap } from "../../common/DemoCollections";
import { fixtureManifest } from "../fixtures";

export async function localFixture(
  run: string,
  selection?: Pick<ReturnType<typeof fixtureManifest>, "rows" | "edges">,
) {
  const m = selection ?? fixtureManifest(run);
  const drivers = new Map<string, InMemoryDataItemDBDriver<any, string>>();
  const getDriver = (type: string) => {
    if (!drivers.has(type))
      drivers.set(
        type,
        new InMemoryDataItemDBDriver({
          tableName: type,
          uniquelyIdentifyingFieldName: "id",
          generateUniqueIdentifier: (item) => item.id,
        }),
      );
    return drivers.get(type)!;
  };
  const values = new StructuredInMemoryBackend();
  const config = {
    typeInfoMap: DemoCollectionTypeInfoMap,
    getDriver,
    indexing: getTypeInfoORMIndexingConfigFromTypeInfoMap(
      DemoCollectionTypeInfoMap,
      {
        backend: {
          values,
          valueWriter: values,
          text: new FullTextMemoryBackend(),
        },
        allowFullScanFallback: true,
        relations: { backend: new RelationalInMemoryBackend() },
      },
    ),
  };
  const orm = new TypeInfoORMService(config);
  for (const row of m.rows) {
    await getDriver(row.type).createItem(row.item);
    await orm.indexItemIndexes(row.type, row.item);
  }
  for (const edge of m.edges) await orm.createRelationship(edge);
  return { orm, config, drivers };
}

/** Dedicated local Health store to rehearse scoped monitor enumeration without shared data. */
export async function localHealthStore() {
  const { DriverHealthStore } =
    await import("../../../src/health/DriverHealthStore");
  return new DriverHealthStore(
    new InMemoryDataItemDBDriver({
      tableName: "LocalHealth",
      uniquelyIdentifyingFieldName: "id",
    }),
  );
}
