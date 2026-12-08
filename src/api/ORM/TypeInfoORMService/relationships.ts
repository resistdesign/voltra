import { validateRelationshipOperation } from "./validation";
/** Internal relationships for TypeInfoORMService. */

import {
  BaseItemRelationshipInfo,
  ItemRelationshipInfo,
  ItemRelationshipInfoIdentifyingKeys,
  ItemRelationshipInfoKeys,
  ItemRelationshipOriginatingItemInfo,
} from "../../../common/ItemRelationshipInfoTypes";
import {
  ComparisonOperators,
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
    cleanedItem[rIK] = relationshipItem[rIK];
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

  if (service.config.indexing?.relations) {
    const driver = getIndexingRelationshipDriverInternal(service);

    await driver.createRelationship(
      cleanedItem,
      relatedTypeName,
      !relationshipIsMultiple,
    );

    return true;
  }
  const driver = getRelationshipDriverInternal(
    service,
    fromTypeName,
    fromTypeFieldName,
  );
  if (relationshipIsMultiple) {
    await driver.createItem(cleanedItem);
  } else {
    // VALIDATION: Need to update when the field is not an array.
    const {
      items: [
        { [ItemRelationshipInfoIdentifyingKeys.id]: existingIdentifier },
      ] = [{} as ItemRelationshipInfo],
    } = (await driver.listItems(
      {
        criteria: {
          and: [
            {
              fieldName: ItemRelationshipInfoKeys.fromTypeName,
              operator: ComparisonOperators.EQUALS,
              value: fromTypeName,
            },
            {
              fieldName: ItemRelationshipInfoKeys.fromTypeFieldName,
              operator: ComparisonOperators.EQUALS,
              value: fromTypeFieldName,
            },
          ],
        },
        itemsPerPage: 1,
      },
      [ItemRelationshipInfoIdentifyingKeys.id],
    )) as ListItemsResults<ItemRelationshipInfo>;

    if (existingIdentifier) {
      await driver.updateItem(existingIdentifier, cleanedItem);
    } else {
      await driver.createItem(cleanedItem);
    }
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
  const { items: itemList = [], cursor } = (await driver.listItems({
    criteria: {
      and: [
        {
          fieldName: ItemRelationshipInfoKeys.fromTypeName,
          operator: ComparisonOperators.EQUALS,
          value: fromTypeName,
        },
        {
          fieldName: ItemRelationshipInfoKeys.fromTypePrimaryFieldValue,
          operator: ComparisonOperators.EQUALS,
          value: fromTypePrimaryFieldValue,
        },
        {
          fieldName: ItemRelationshipInfoKeys.fromTypeFieldName,
          operator: ComparisonOperators.EQUALS,
          value: fromTypeFieldName,
        },
        {
          fieldName: ItemRelationshipInfoKeys.toTypePrimaryFieldValue,
          operator: ComparisonOperators.EQUALS,
          value: toTypePrimaryFieldValue,
        },
      ],
    },
  })) as ListItemsResults<ItemRelationshipInfo>;
  for (const item of itemList) {
    const { id: itemId } = item;

    await driver.deleteItem(itemId);
  }
  return {
    success: true,
    remainingItemsExist: !!cursor,
  };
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
  const { relationshipItemOrigin, ...remainingConfig } = config;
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

  const results = service.config.indexing?.relations
    ? await getIndexingRelationshipDriverInternal(service).listRelationships(
        {
          relationshipItemOrigin: {
            fromTypeName,
            fromTypeFieldName,
            fromTypePrimaryFieldValue,
          },
          ...remainingConfig,
        },
        relatedTypeName,
      )
    : await getRelationshipDriverInternal(
        service,
        fromTypeName,
        fromTypeFieldName,
      ).listItems({
        ...remainingConfig,
        criteria: {
          and: [
            {
              fieldName: ItemRelationshipInfoKeys.fromTypeName,
              operator: ComparisonOperators.EQUALS,
              value: fromTypeName,
            },
            {
              fieldName: ItemRelationshipInfoKeys.fromTypeFieldName,
              operator: ComparisonOperators.EQUALS,
              value: fromTypeFieldName,
            },
            {
              fieldName: ItemRelationshipInfoKeys.fromTypePrimaryFieldValue,
              operator: ComparisonOperators.EQUALS,
              value: fromTypePrimaryFieldValue,
            },
          ],
        },
      });

  return results as ListItemsResults<ItemRelationshipInfo>;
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
