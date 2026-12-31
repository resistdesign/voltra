import {
  TypeInfoORMService,
  type TypeInfoORMServiceConfig,
} from "../../src/api/ORM/TypeInfoORMService";
import { TypeInfoORMHealthMonitor } from "../../src/health/TypeInfoORMHealthMonitor";
import type { HealthStore } from "../../src/health/Types";

/** Constant payload accepted by the dedicated scheduled Lambda. */
export const DEMO_HEALTH_EVENT = { voltraScheduledHealth: true } as const;

/** Build one bounded apply pass for the IAM-only demo worker. */
export const createDemoHealthHandler =
  (config: TypeInfoORMServiceConfig, store: HealthStore) =>
  async (event: unknown) => {
    if (
      !event ||
      typeof event !== "object" ||
      Object.keys(event).length !== 1 ||
      !("voltraScheduledHealth" in event) ||
      event.voltraScheduledHealth !== true
    ) {
      throw new Error("Expected the scheduled Voltra Health event");
    }
    const monitor = new TypeInfoORMHealthMonitor({
      orm: new TypeInfoORMService(config),
      store,
      repairMode: "apply",
      maxCanonicalItemsPerRun: 25,
      maxIndexDocumentsPerRun: 40,
      maxRepairsPerRun: 8,
      indexPageSize: 20,
      retentionPageSize: 20,
    });
    const result = await monitor.repair();
    console.info("Demo Health pass", result);
    return result;
  };
