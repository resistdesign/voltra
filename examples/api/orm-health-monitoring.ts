import {
  TypeInfoORMService,
  type DataItemDBDriver,
  type RouteMap,
} from "@resistdesign/voltra/api";
import {
  DriverHealthStore,
  TypeInfoORMHealthMonitor,
  TypeInfoORMHealthOperationRecorder,
  addTypeInfoORMHealthMCPToRouteMap,
  type HealthRecord,
} from "@resistdesign/voltra/health";

// Use the authoritative persisted model map and the same drivers as the API.
declare const orm: TypeInfoORMService;

// Health uses one normal driver-backed record collection.
// DynamoDB, in-memory, S3-backed custom drivers, and future drivers can all
// satisfy the same DataItemDBDriver contract.
declare const healthDriver: DataItemDBDriver<HealthRecord, "id">;

const store = new DriverHealthStore(healthDriver);
const monitor = new TypeInfoORMHealthMonitor({
  orm,
  store,
  repairMode: "apply",
  maxCanonicalItemsPerRun: 25,
  // Keep a deterministic sweep for complete traversal.
  maxIndexDocumentsPerRun: 100,
  maxRepairsPerRun: 20,
});

// Attach once in the application process. Only slow or failed operations are
// persisted, keeping normal ORM traffic lightweight.
const operationRecorder = new TypeInfoORMHealthOperationRecorder({
  store,
  slowOperationMs: 1000,
});
operationRecorder.attach(orm);

// Safe for CI, diagnostics, or an operator preview.
export const previewHealth = async () => monitor.preview();

// Suitable for a frequent scheduled job (for example every 15 minutes).
// Serialize apply invocations for this index. Reuse its Health store to resume.
export const runHealthJob = async () => monitor.repair();
export const readApplyProgress = async () => monitor.progress("apply");

// Expose preview and its progress to authorized operators with a separate checkpoint.
const diagnostics = new TypeInfoORMHealthMonitor({
  orm,
  store,
  repairMode: "preview",
});
export const addHealthMCP = (routeMap: RouteMap): RouteMap =>
  addTypeInfoORMHealthMCPToRouteMap(routeMap, {
    monitor: diagnostics,
    path: "health-mcp",
    name: "My App Health",
    version: "1.0.0",
    authConfig: {
      allowedRoles: ["HealthAdmin"],
    },
  });
