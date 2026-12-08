import { DATA_ITEM_DB_DRIVER_ERRORS } from "../drivers/common";
import { listRelationshipSet } from "./relationshipQueries";
import { canonicalRelationshipKey } from "./relationshipIdentity";
import { verifyRelationshipEndpoint } from "./relationshipMaintenance";
import { encodeRelationEntityId } from "../../Indexing/rel/entityIdentity";
import { validateRelationshipOperation } from "./validation";
/** Internal relationships for TypeInfoORMService. */

import {
  BaseItemRelationshipInfo,
  ItemRelationshipInfo,
  ItemRelationshipInfoKeys,
  ItemRelationshipOriginatingItemInfo,
} from "../../../common/ItemRelationshipInfoTypes";
import {
  ListItemsResults,
  ListRelationshipsConfig,
} from "../../../common/SearchTypes";
import {
  DeleteRelationshipResults,
  TypeInfoORMServiceError,
} from "../../../common/TypeInfoORM";
import {
  TypeInfoDataItem,
  TypeInfoField,
  TypeOperation,
} from "../../../common/TypeParsing/TypeInfo";
import type { ORMServiceContext } from "./ServiceContext";
import {
  getIndexingRelationshipDriverInternal,
  getRelationshipDriverInternal,
} from "./driverUtils";
import { getTypeInfo } from "./typeInfoUtils";
import { validateORMRelationshipItem } from "./validation";

/**
 * Strip a relationship item down to its identifying keys.
 * @returns Relationship item containing only identifying fields.
 * */
export const cleanRelationshipItem = (
  /**
   * Relationship item to normalize.
   */
  relationshipItem: BaseItemRelationshipInfo,
): BaseItemRelationshipInfo => {
  const relItemKeys = Object.values(ItemRelationshipInfoKeys);
  const cleanedItem: Partial<BaseItemRelationshipInfo> = {};

  for (const rIK of relItemKeys) {
    (cleanedItem as Record<string, unknown>)[rIK] = relationshipItem[rIK];
  }

  return cleanedItem as BaseItemRelationshipInfo;
};

/** Fail before canonical deletion when native endpoint discovery/guarded cleanup is unavailable. */
export const ensureRelationshipCleanupSupported = (
  service: ORMServiceContext,
  typeName: string,
): void => {
  const relations = service.config.indexing?.relations;
  if (relations) {
    if (!relations.backend.cleanupEndpointPage)
      throw new Error("RELATIONSHIP_ENDPOINT_CLEANUP_UNSUPPORTED");
  } else {
    const driver = getRelationshipDriverInternal(service, typeName, "");
    if (
      !driver.listIncidentRelationships ||
      !driver.deleteItemIfUnchanged ||
      !driver.readItemStronglyConsistent
    )
      throw new Error("RELATIONSHIP_ENDPOINT_CLEANUP_UNSUPPORTED");
  }
};

/**
 * @returns Promise resolved once cleanup is complete.
 */
export const cleanupRelationships = async (
  service: ORMServiceContext,
  /**
   * Relationship originating item used for cleanup.
   */
  relationshipOriginatingItem: ItemRelationshipOriginatingItemInfo,
): Promise<void> => {
  const relations = service.config.indexing?.relations;
  const { fromTypeName: typeName, fromTypePrimaryFieldValue: id } =
    relationshipOriginatingItem;
  const limits = service.config.indexing?.limits;
  const maxPages = limits?.maxBackendPages ?? 256,
    maxRows = limits?.maxCandidates ?? 10000;
  const pageSize = Math.min(100, limits?.sourcePageSize ?? 32);
  let pages = 0,
    rows = 0,
    cursor: string | undefined;
  const limit = () => {
    if (pages++ >= maxPages || rows >= maxRows)
      throw new Error("RELATIONSHIP_CLEANUP_BUDGET_EXCEEDED");
    return Math.min(pageSize, maxRows - rows);
  };
  if (relations) {
    if (!relations.backend.cleanupEndpointPage)
      throw new Error("RELATIONSHIP_ENDPOINT_CLEANUP_UNSUPPORTED");
    do {
      const start = cursor;
      const page = await relations.backend.cleanupEndpointPage(
        encodeRelationEntityId(typeName, id),
        { limit: limit(), cursor },
      );
      rows += page.evaluatedCount;
      if (page.cursor && page.cursor === start)
        throw new Error("RELATIONSHIP_NON_ADVANCING_SOURCE");
      cursor = page.cursor;
    } while (cursor);
  } else if (service.config.getRelationshipDriver) {
    const driver = getRelationshipDriverInternal(service, typeName, "");
    if (
      !driver.listIncidentRelationships ||
      !driver.deleteItemIfUnchanged ||
      !driver.readItemStronglyConsistent
    )
      throw new Error("RELATIONSHIP_ENDPOINT_CLEANUP_UNSUPPORTED");
    let more = true;
    while (more) {
      const page = await driver.listIncidentRelationships(
        { typeName, id },
        { limit: limit(), after: cursor },
      );
      rows += page.evaluatedCount;
      for (const reference of page.items) {
        let current;
        try {
          current = await driver.readItemStronglyConsistent(reference.id);
        } catch (error: any) {
          if (error?.message !== DATA_ITEM_DB_DRIVER_ERRORS.ITEM_NOT_FOUND)
            throw error;
          continue;
        }
        const stored = current as typeof current & { toTypeName?: string };
        if (
          (current.fromTypeName === typeName &&
            current.fromTypePrimaryFieldValue === id) ||
          (stored.toTypeName === typeName &&
            current.toTypePrimaryFieldValue === id)
        ) {
          if (!(await driver.deleteItemIfUnchanged(reference.id, current)))
            throw new Error("RELATIONSHIP_CONCURRENT_MUTATION");
        }
      }
      if (page.hasMore && (page.lastId === undefined || page.lastId === cursor))
        throw new Error("RELATIONSHIP_NON_ADVANCING_SOURCE");
      cursor = page.lastId;
      more = page.hasMore;
    }
  }
  if (service.config.createRelationshipCleanupItem) {
    await service.config.createRelationshipCleanupItem(
      relationshipOriginatingItem,
    );
  }
};

/**
 * Create a new relationship between two items.
 * @param relationshipItem Relationship item to create.
 *
 * @returns True when the relationship was created.
 * */
export const createRelationship = async (
  service: ORMServiceContext,
  relationshipItem: BaseItemRelationshipInfo,
): Promise<boolean> => {
  validateORMRelationshipItem(service, relationshipItem, []);
  validateRelationshipOperation(
    service,
    relationshipItem,
    TypeOperation.UPDATE,
  );

  const cleanedItem = cleanRelationshipItem(relationshipItem);
  const { fromTypeName, fromTypeFieldName } = cleanedItem;
  const {
    fields: {
      [fromTypeFieldName]: { array: relationshipIsMultiple = false } = {},
    } = {},
  } = getTypeInfo(service, fromTypeName);
  const {
    fields: { [fromTypeFieldName]: { typeReference = undefined } = {} } = {},
  } = getTypeInfo(service, fromTypeName);
  const relatedTypeName =
    typeof typeReference === "string" ? typeReference : undefined;

  if (!relatedTypeName) {
    throw new Error(TypeInfoORMServiceError.INVALID_RELATIONSHIP);
  }

  const verifyEndpoints = async () => {
    for (const [typeName, id] of [
      [fromTypeName, cleanedItem.fromTypePrimaryFieldValue],
      [relatedTypeName, cleanedItem.toTypePrimaryFieldValue],
    ] as const) {
      if (!(await verifyRelationshipEndpoint(service, typeName, id)).exists)
        throw new Error("RELATIONSHIP_ENDPOINT_NOT_FOUND");
    }
  };
  await verifyEndpoints();

  if (service.config.indexing?.relations) {
    const driver = getIndexingRelationshipDriverInternal(service);

    const committed = await driver.createRelationship(
      cleanedItem,
      relatedTypeName,
      !relationshipIsMultiple,
    );
    try {
      await verifyEndpoints();
    } catch (error) {
      await service.config.indexing.relations.backend.invalidateRecord?.(
        committed,
      );
      throw error;
    }
    return true;
  }
  const driver = getRelationshipDriverInternal(
    service,
    fromTypeName,
    fromTypeFieldName,
  );
  // Canonical relationship collections use one stable identity per single-valued
  // origin slot, or per multi-valued edge. Concurrent replacement cannot create
  // two single-valued records, and repeating a create is idempotent.
  const id = canonicalRelationshipKey(
    cleanedItem,
    relatedTypeName,
    relationshipIsMultiple,
    cleanedItem.toTypePrimaryFieldValue,
  );
  const stored = {
    ...cleanedItem,
    id,
    toTypeName: relatedTypeName,
    multiple: relationshipIsMultiple,
  };
  await driver.updateItem(id, stored);
  try {
    await verifyEndpoints();
  } catch (error) {
    if (driver.deleteItemIfUnchanged)
      await driver.deleteItemIfUnchanged(id, stored);
    throw error;
  }

  return true;
};

/**
 * Delete a relationship between two items.
 * @param relationshipItem Relationship item to delete.
 *
 * @returns Deletion results including whether items remain.
 * */
export const deleteRelationship = async (
  service: ORMServiceContext,
  relationshipItem: BaseItemRelationshipInfo,
): Promise<DeleteRelationshipResults> => {
  validateORMRelationshipItem(service, relationshipItem, []);
  validateRelationshipOperation(
    service,
    relationshipItem,
    TypeOperation.UPDATE,
  );
  validateRelationshipOperation(
    service,
    relationshipItem,
    TypeOperation.DELETE,
  );

  const cleanedItem = cleanRelationshipItem(relationshipItem);
  const {
    fromTypeName,
    fromTypeFieldName,
    fromTypePrimaryFieldValue,
    toTypePrimaryFieldValue,
  } = cleanedItem;
  const {
    fields: { [fromTypeFieldName]: { typeReference = undefined } = {} } = {},
  } = getTypeInfo(service, fromTypeName);
  const relatedTypeName =
    typeof typeReference === "string" ? typeReference : undefined;

  if (!relatedTypeName) {
    throw new Error(TypeInfoORMServiceError.INVALID_RELATIONSHIP);
  }

  if (service.config.indexing?.relations) {
    const driver = getIndexingRelationshipDriverInternal(service);
    await driver.deleteRelationship(cleanedItem, relatedTypeName);

    return {
      success: true,
      remainingItemsExist: false,
    };
  }
  const driver = getRelationshipDriverInternal(
    service,
    fromTypeName,
    fromTypeFieldName,
  );
  if (!driver.deleteItemIfUnchanged)
    throw new Error("RELATIONSHIP_SNAPSHOT_DELETE_UNSUPPORTED");
  const multiple = !!getTypeInfo(service, fromTypeName).fields?.[
    fromTypeFieldName
  ]?.array;
  const id = canonicalRelationshipKey(
    cleanedItem,
    relatedTypeName,
    multiple,
    toTypePrimaryFieldValue,
  );
  let current;
  try {
    current = await driver.readItem(id);
  } catch (error: any) {
    if (error?.message !== DATA_ITEM_DB_DRIVER_ERRORS.ITEM_NOT_FOUND)
      throw error;
    return { success: true, remainingItemsExist: false };
  }
  const stored = current as typeof current & { toTypeName?: string };
  if (
    current.toTypePrimaryFieldValue !== toTypePrimaryFieldValue ||
    stored.toTypeName !== relatedTypeName
  )
    return { success: true, remainingItemsExist: false };
  const success = await driver.deleteItemIfUnchanged(id, current);
  if (!success) throw new Error("RELATIONSHIP_CONCURRENT_MUTATION");
  return { success: true, remainingItemsExist: false };
};

/**
 * List the relationships for a given item.
 * @param config Relationship list configuration.
 * @returns Relationship items and paging cursor.
 * */
export const listRelationships = async (
  service: ORMServiceContext,
  config: ListRelationshipsConfig,
): Promise<ListItemsResults<ItemRelationshipInfo>> => {
  const { relationshipItemOrigin } = config;
  validateORMRelationshipItem(service, relationshipItemOrigin, [
    ItemRelationshipInfoKeys.toTypePrimaryFieldValue,
  ]);

  validateRelationshipOperation(
    service,
    relationshipItemOrigin,
    TypeOperation.READ,
  );
  const { fromTypeName, fromTypeFieldName, fromTypePrimaryFieldValue } =
    relationshipItemOrigin;
  const {
    fields: { [fromTypeFieldName]: { typeReference = undefined } = {} } = {},
  } = getTypeInfo(service, fromTypeName);
  const relatedTypeName =
    typeof typeReference === "string" ? typeReference : undefined;

  if (!relatedTypeName) {
    throw new Error(TypeInfoORMServiceError.INVALID_RELATIONSHIP);
  }

  return listRelationshipSet(service, config, relatedTypeName);
};

/**
 * List related items for the relationship origin.
 * @param config Relationship list configuration.
 * @param selectedFields Optional fields to select on related items.
 * @returns Items and cursor for related items.
 */
export const listRelatedItems = async (
  service: ORMServiceContext,
  config: ListRelationshipsConfig,
  selectedFields?: (keyof TypeInfoDataItem)[],
) => {
  const {
    relationshipItemOrigin: { fromTypeName, fromTypeFieldName },
  } = config;
  const {
    fields: {
      [fromTypeFieldName]: {
        typeReference = undefined,
      } = {} as Partial<TypeInfoField>,
    } = {},
  } = getTypeInfo(service, fromTypeName);
  const targetTypeInfo =
    typeof typeReference === "string"
      ? getTypeInfo(service, typeReference)
      : undefined;

  if (
    typeof typeReference === "string" &&
    typeof targetTypeInfo !== "undefined"
  ) {
    const { cursor, items: relationshipItems = [] } =
      await service.api.listRelationships(config);
    const items: Partial<TypeInfoDataItem>[] = [];

    for (const rItm of relationshipItems) {
      const { toTypePrimaryFieldValue } = rItm;
      const itm: Partial<TypeInfoDataItem> = await service.api.read(
        typeReference,
        toTypePrimaryFieldValue,
        selectedFields,
      );

      items.push(itm);
    }

    return {
      items,
      cursor,
    };
  } else {
    throw new Error(TypeInfoORMServiceError.INVALID_RELATIONSHIP);
  }
};
