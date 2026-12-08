import { DATA_ITEM_DB_DRIVER_ERRORS } from "../drivers/common";
import { listRelationshipSet } from "./relationshipQueries";
import { canonicalRelationshipKey } from "./relationshipIdentity";
import {
  verifyRelationshipEndpoint,
  relationshipDescriptors,
} from "./relationshipMaintenance";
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
  if (relations) {
    const encode = encodeRelationEntityId;
    const { fromTypeName: typeName, fromTypePrimaryFieldValue: id } =
      relationshipOriginatingItem;
    const entity = encode(typeName, id);
    let pages = 0;
    for (const definition of relationshipDescriptors(service)) {
      for (const direction of ["out", "in"] as const) {
        if (
          (direction === "out"
            ? definition.fromTypeName
            : definition.toTypeName) !== typeName
        )
          continue;
        let cursor: string | undefined;
        do {
          if (
            ++pages > (service.config.indexing?.limits?.maxBackendPages ?? 256)
          )
            throw new Error("RELATIONSHIP_CLEANUP_BUDGET_EXCEEDED");
          const page = await (direction === "out"
            ? relations.backend.getOutgoing(entity, definition.relation!, {
                limit: 100,
                cursor,
              })
            : relations.backend.getIncoming(entity, definition.relation!, {
                limit: 100,
                cursor,
              }));
          for (const edge of page.edges)
            await relations.backend.removeEdge(edge.key);
          if (page.nextCursor && page.nextCursor === cursor)
            throw new Error("RELATIONSHIP_NON_ADVANCING_SOURCE");
          cursor = page.nextCursor;
        } while (cursor);
      }
    }
  }
  if (!relations && service.config.getRelationshipDriver) {
    const { fromTypeName: typeName, fromTypePrimaryFieldValue: id } =
      relationshipOriginatingItem;
    let pages = 0;
    for (const definition of relationshipDescriptors(service)) {
      if (
        definition.fromTypeName !== typeName &&
        definition.toTypeName !== typeName
      )
        continue;
      const driver = getRelationshipDriverInternal(
        service,
        definition.fromTypeName,
        definition.fieldName,
      );
      if (!driver.listItemsByIdentity || !driver.deleteItemIfUnchanged)
        continue; // Health reports unsupported capabilities; never issue an unguarded delete.
      let after: string | number | undefined;
      let more = true;
      while (more) {
        if (++pages > (service.config.indexing?.limits?.maxBackendPages ?? 256))
          throw new Error("RELATIONSHIP_CLEANUP_BUDGET_EXCEEDED");
        const page = await driver.listItemsByIdentity({ limit: 100, after });
        for (const item of page.items) {
          const stored = item as typeof item & { toTypeName?: string };
          if (
            item.fromTypeName !== definition.fromTypeName ||
            item.fromTypeFieldName !== definition.fieldName
          )
            continue;
          if (
            (item.fromTypeName === typeName &&
              item.fromTypePrimaryFieldValue === id) ||
            (stored.toTypeName === typeName &&
              item.toTypePrimaryFieldValue === id)
          )
            await driver.deleteItemIfUnchanged(item.id!, item);
        }
        const last = page.items.at(-1)?.id;
        if (page.hasMore && (last === undefined || last === after))
          throw new Error("RELATIONSHIP_NON_ADVANCING_SOURCE");
        after = last;
        more = page.hasMore;
      }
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
    const relation = service.config.indexing.relations.relationNameFor(
      fromTypeName,
      fromTypeFieldName,
    );
    if (
      relationshipDescriptors(service).filter(
        (d) => d.fromTypeName === fromTypeName && d.relation === relation,
      ).length !== 1
    )
      throw new Error("RELATIONSHIP_IDENTITY_COLLISION");
    const driver = getIndexingRelationshipDriverInternal(service);

    await driver.createRelationship(
      cleanedItem,
      relatedTypeName,
      !relationshipIsMultiple,
    );
    // A raced endpoint deletion is reported, not returned as a successful create.
    // Health can remove residual invalid intent with canonical evidence and CAS.
    await verifyEndpoints();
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
  await verifyEndpoints();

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
