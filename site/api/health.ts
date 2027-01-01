import {
  DynamoDBDataItemDBDriver,
  TypeInfoORMService,
  type RouteMap,
  type TypeInfoORMServiceConfig,
} from "../../src/api";
import {
  DriverHealthStore,
  TypeInfoORMHealthMonitor,
  TypeInfoORMHealthOperationRecorder,
  addTypeInfoORMHealthMCPToRouteMap,
  type HealthRecord,
} from "../../src/health";
import { DEMO_HEALTH_MCP_ROUTE_PATH } from "../common/Constants";
import { readHealthTableNameFromEnv } from "../common/HealthTable";

const demoHealthDriver = new DynamoDBDataItemDBDriver<HealthRecord, "id">({
  tableName: readHealthTableNameFromEnv(process.env),
  uniquelyIdentifyingFieldName: "id",
});

/** Shared Health store used by demo telemetry and scheduled-style monitoring. */
export const demoHealthStore = new DriverHealthStore(demoHealthDriver);

/** Lightweight recorder attached to normal demo ORM traffic. */
export const demoHealthOperationRecorder =
  new TypeInfoORMHealthOperationRecorder({
    store: demoHealthStore,
  });

/**
 * Add a public, non-destructive Health MCP endpoint to the demo RouteMap.
 *
 * The live demo intentionally exposes preview only. Production consumers can
 * enable the repair tool behind their own authenticated Voltra role/group.
 */
export const addDemoHealthMCPToRouteMap = (
  routeMap: RouteMap,
  ormConfig: TypeInfoORMServiceConfig,
): RouteMap => {
  const orm = new TypeInfoORMService({
    ...ormConfig,
  });
  const monitor = new TypeInfoORMHealthMonitor({
    orm,
    store: demoHealthStore,
    repairMode: "preview",
    maxIndexDocumentsPerRun: 40,
    maxCanonicalItemsPerRun: 10,
    indexProbeCount: 0,
    maxProbeIndexDocumentsPerRun: 0,
    maxRepairsPerRun: 0,
    indexPageSize: 20,
    retentionPageSize: 20,
  });

  return addTypeInfoORMHealthMCPToRouteMap(routeMap, {
    monitor,
    path: DEMO_HEALTH_MCP_ROUTE_PATH,
    name: "Voltra Health Demo",
    version: "1.0.0",
    authConfig: {
      public: true,
    },
  });
};
