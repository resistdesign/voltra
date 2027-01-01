import {
  TypeInfoORMService,
  type TypeInfoORMServiceConfig,
} from "../../src/api/ORM/TypeInfoORMService";
import { TypeInfoORMHealthMonitor } from "../../src/health/TypeInfoORMHealthMonitor";
import type { HealthStore } from "../../src/health/Types";

import { DEMO_HEALTH_EVENT } from "../common/Constants";

/** Build one bounded apply pass for the IAM-only demo worker. */
export const createDemoHealthHandler =
  (config: TypeInfoORMServiceConfig, store: HealthStore) =>
  async (event: unknown) => {
    if (
      !event ||
      typeof event !== "object" ||
      Object.keys(event).length !== 1 ||
      !("voltraScheduledHealth" in event) ||
      event.voltraScheduledHealth !== DEMO_HEALTH_EVENT.voltraScheduledHealth
    ) {
      throw new Error("Expected the scheduled Voltra Health event");
    }
    const monitor = new TypeInfoORMHealthMonitor({
      orm: new TypeInfoORMService(config),
      store,
      repairMode: "apply",
      maxCanonicalItemsPerRun: 250,
      maxIndexDocumentsPerRun: 5000,
      maxRepairsPerRun: 64,
      indexPageSize: 64,
      retentionPageSize: 100,
    });
    const result = await monitor.repair();
    console.info("Demo Health pass", result);
    return result;
  };
