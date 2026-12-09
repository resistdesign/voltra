import { IaC } from "../../site/iac";
import {
  DEMO_COLLECTION_TYPE_NAMES,
  DemoCollectionTypeInfoMap,
} from "../../site/common/DemoCollections";
import { DemoTypeInfoMap } from "../../site/common/DemoTypeInfoMap";
import { TypeInfoORMService } from "../api/ORM/TypeInfoORMService";

/** Compare actual demo provisioning and ORM maintenance without any storage IO. */
export const runDemoCollectionScope = async () => {
  const previousTable = process.env.INDEXING_TABLE;
  // Import the real route configuration without requiring deployment settings.
  let config;
  try {
    process.env.INDEXING_TABLE = "DemoCollectionScopeTest";
    config = (await import("../../site/api/routeMap")).DEMO_ORM_CONFIG;
  } finally {
    if (previousTable === undefined) delete process.env.INDEXING_TABLE;
    else process.env.INDEXING_TABLE = previousTable;
  }
  const DEMO_ORM_CONFIG = config;
  const template = IaC.toJSON();
  const resources = template.Resources!;
  const tables = Object.entries(resources)
    .filter(
      ([name, resource]) =>
        resource.Type === "AWS::DynamoDB::Table" &&
        name !== "IndexingTable" &&
        name !== "HealthTable",
    )
    .map(([name]) => name.replace(/Table$/, ""))
    .sort();
  const apiFunction = resources.APIFunction;
  if (apiFunction.Type !== "AWS::Lambda::Function") {
    throw new Error("Demo API function is missing.");
  }
  const variables = apiFunction.Properties!.Environment!.Variables!;
  const orm = new TypeInfoORMService(DEMO_ORM_CONFIG);
  const descriptors = orm.getIndexMaintenanceTypeDescriptors();
  const nonPersisted = [
    "MCPDemoListPeopleInput",
    "MCPDemoListPeopleOutput",
    "MCPDemoGetPersonInput",
    "MCPDemoSearchCarsInput",
    "MCPDemoSearchCarsOutput",
  ];
  return {
    tables,
    rebuildScope: [...DEMO_COLLECTION_TYPE_NAMES].sort(),
    ormScope: Object.keys(DEMO_ORM_CONFIG.typeInfoMap).sort(),
    maintenanceScope: descriptors.map(({ typeName }) => typeName).sort(),
    indexingScope: Object.keys(
      DEMO_ORM_CONFIG.indexing.fieldsByType ?? {},
    ).sort(),
    environmentMatches:
      DEMO_COLLECTION_TYPE_NAMES.every(
        (name) =>
          JSON.stringify(variables[`TABLE_${name.toUpperCase()}`]) ===
          JSON.stringify({ Ref: `${name}Table` }),
      ) &&
      Object.keys(variables).filter((name) => name.startsWith("TABLE_"))
        .length === tables.length,
    driversResolve: DEMO_COLLECTION_TYPE_NAMES.every(
      (name) => !!DEMO_ORM_CONFIG.getDriver(name),
    ),
    nonPersistedExcluded: nonPersisted.every((name) => {
      try {
        DEMO_ORM_CONFIG.getDriver(name);
        return false;
      } catch {
        return (
          !Object.hasOwn(DemoCollectionTypeInfoMap, name) &&
          !!DemoTypeInfoMap[name]?.primaryField
        );
      }
    }),
    fullSchemasRetained: Object.keys(DemoTypeInfoMap).length === 16,
    primaryKeySchemasMatch: DEMO_COLLECTION_TYPE_NAMES.every((name) => {
      const primary = DemoCollectionTypeInfoMap[name].primaryField!;
      const table: any = resources[`${name}Table`];
      const expected =
        DemoCollectionTypeInfoMap[name].fields?.[primary]?.type === "number"
          ? "N"
          : "S";
      return (
        table.Properties.AttributeDefinitions.some(
          (a: any) =>
            a.AttributeName === primary && a.AttributeType === expected,
        ) && table.Properties.BillingMode === "PAY_PER_REQUEST"
      );
    }),
    inheritedProjectionCollectionsRetained:
      DemoCollectionTypeInfoMap.MCPDemoPerson.tags?.persisted === true &&
      DemoCollectionTypeInfoMap.MCPDemoCar.tags?.persisted === true,
  };
};
