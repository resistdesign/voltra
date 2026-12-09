import { DemoDataItemDriver } from "./drivers/DemoDataItemDriver";
import {
  addRouteMapToRouteMap,
  addRoutesToRouteMap,
  getTypeInfoORMIndexingConfigFromTypeInfoMap,
  getTypeInfoORMRouteMap,
  type RouteMap,
  type TypeInfoORMServiceConfig,
} from "../../src/api";
import type { TypeInfo } from "../../src/common";
import { DEMO_ORM_ROUTE_PATH } from "../common/Constants";
import { DemoCollectionTypeInfoMap } from "../common/DemoCollections";
import {
  addDemoHealthMCPToRouteMap,
  demoHealthOperationRecorder,
} from "./health";
import {
  indexBackend,
  indexMutationCoordinator,
  relationalBackend,
  structuredStringTokenizer,
} from "./indexing";
import { addDemoMCPToRouteMap } from "./mcp";

/**
 * Base route map containing lightweight demo routes that do not rely on DynamoDB.
 */
declare const __VOLTRA_DEPLOYED_REVISION__: string;

export const ROUTE_MAP: RouteMap = addRoutesToRouteMap({}, [
  {
    path: "/revision",
    authConfig: { public: true },
    handler: () => ({
      revision:
        typeof __VOLTRA_DEPLOYED_REVISION__ === "undefined"
          ? "local"
          : __VOLTRA_DEPLOYED_REVISION__,
      contract: "set-orm-v3-authority-locator",
    }),
  },
  {
    path: "/confirmation-protected",
    authConfig: { anyAuthorized: true },
    handler: () => "authenticated",
  },
  {
    path: "/hello",
    /**
     * Simple hello-world route demonstrating the router wiring.
     */
    handler: async () => {
      return "UPDATES! :D";
    },
    authConfig: {
      public: true,
    },
  },
]);

/**
 * Shared demo ORM configuration used by both RPC routes and MCP tools.
 */
export const DEMO_ORM_CONFIG = {
  typeInfoMap: DemoCollectionTypeInfoMap,
  /**
   * Supplies a DynamoDB driver keyed by the demo type's primary field.
   */
  getDriver: (typeName: string) => {
    const { primaryField }: Partial<TypeInfo> =
      DemoCollectionTypeInfoMap[typeName] || {};

    if (primaryField) {
      const tableName =
        process.env[`TABLE_${typeName.toUpperCase()}`] ?? typeName;

      // Required mutable primaries accept imports; existing optional readonly
      // Person/Car primaries retain ordinary UUID generation.
      const primaryInfo =
        DemoCollectionTypeInfoMap[typeName].fields?.[primaryField];
      return new DemoDataItemDriver(
        tableName,
        primaryField,
        primaryInfo?.optional === false && primaryInfo?.readonly === false,
      );
    }

    throw new Error("Invalid type.");
  },
  observability: {
    onOperation: demoHealthOperationRecorder.observe,
  },
  indexing: getTypeInfoORMIndexingConfigFromTypeInfoMap(
    DemoCollectionTypeInfoMap,
    {
      mutationCoordinator: indexMutationCoordinator,
      backend: indexBackend,
      tokenizer: structuredStringTokenizer,
      allowFullScanFallback: true,
      relations: {
        backend: relationalBackend,
      },
    },
  ),
} satisfies TypeInfoORMServiceConfig;

const ROUTE_MAP_WITH_ORM: RouteMap = addRouteMapToRouteMap(
  ROUTE_MAP,
  getTypeInfoORMRouteMap(DEMO_ORM_CONFIG, {
    public: true,
  }),
  DEMO_ORM_ROUTE_PATH,
);

const ROUTE_MAP_WITH_MCP: RouteMap = addDemoMCPToRouteMap(
  ROUTE_MAP_WITH_ORM,
  DEMO_ORM_CONFIG,
);

/**
 * Complete demo API route map, including the application MCP endpoint and the
 * public read-only Health MCP endpoint.
 */
export const ROUTE_MAP_WITH_DB: RouteMap = addDemoHealthMCPToRouteMap(
  ROUTE_MAP_WITH_MCP,
  DEMO_ORM_CONFIG,
);
