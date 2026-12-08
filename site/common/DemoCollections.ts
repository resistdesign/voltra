import type { TypeInfoMap } from "../../src/common";
import { DemoTypeInfoMap } from "./DemoTypeInfoMap";

/**
 * Demo storage scope, matching the existing provisioning metadata contract.
 * MCP projections inherit persistence tags; keep those existing collections.
 * The full DemoTypeInfoMap remains available for non-storage schema consumers.
 */
export const DemoCollectionTypeInfoMap: TypeInfoMap = Object.fromEntries(
  Object.entries(DemoTypeInfoMap).filter(
    ([, info]) => info.tags?.persisted && typeof info.primaryField === "string",
  ),
);

/** Shared collection enumeration for demo provisioning, rebuild and maintenance. */
export const DEMO_COLLECTION_TYPE_NAMES = Object.keys(
  DemoCollectionTypeInfoMap,
);
