import type { DACRole } from "../../DataAccessControl";
import type { IndexingRelationshipDriver } from "../drivers";
import type { TypeInfoORMService } from "../TypeInfoORMService";
import type {
  TypeInfoORMOperationObserver,
  TypeInfoORMServiceConfig,
} from "./Types";
/** Instance-owned dependencies and mutable state shared by service utilities. */
export type ORMServiceContext = {
  config: TypeInfoORMServiceConfig;
  /** Call the bound public surface so nested operations retain observation hooks. */
  api: Pick<
    TypeInfoORMService,
    | "getIndexMaintenanceTypeDescriptors"
    | "verifyStoredItemForIndexMaintenance"
    | "reindexStoredItem"
    | "replaceItemIndexes"
    | "listRelationships"
    | "read"
    | "indexItemIndexes"
    | "removeItemIndexes"
  >;
  dacRoleCache: Record<string, DACRole>;
  indexingRelationshipDriver?: IndexingRelationshipDriver;
  operationObservers: Set<TypeInfoORMOperationObserver>;
};
