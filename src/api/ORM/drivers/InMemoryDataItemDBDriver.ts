import { OrderedKeyMap } from "./common/OrderedKeyMap";
import { validateLocalSearchCriteria } from "../../../common/SearchValidation";
import {
  DATA_ITEM_DB_DRIVER_ERRORS,
  DataItemDBDriver,
  DataItemDBDriverConfig,
  SupportedDataItemDBDriverEntry,
} from "./common/Types";
import { v4 as UUIDV4 } from "uuid";
import type {
  TypeInfoDataItem,
  TypeInfoMap,
  TypeInfoPack,
} from "../../../common/TypeParsing/TypeInfo";
import type {
  ListItemsConfig,
  ListItemsResults,
} from "../../../common/SearchTypes";
import {
  TypeInfoORMUpdateConfig,
  TypeInfoORMUpdateOperators,
} from "../../../common/TypeInfoORM";
import {
  getFilterTypeInfoDataItemsBySearchCriteria,
  getSortedItems,
} from "../../../common/SearchUtils";
import ConfigTypeInfoMap from "./InMemoryDataItemDBDriver/ConfigTypeInfoMap.json";

type CursorState = {
  offset?: number;
};

const decodeCursor = (cursor?: string): number => {
  if (!cursor) {
    return 0;
  }

  try {
    const parsed = JSON.parse(cursor) as CursorState;
    const offset = parsed.offset ?? 0;
    if (!Number.isFinite(offset) || offset < 0) {
      throw new Error("Invalid cursor offset.");
    }
    return offset;
  } catch (_error) {
    throw {
      message: DATA_ITEM_DB_DRIVER_ERRORS.INVALID_CURSOR,
      cursor,
    };
  }
};

const encodeCursor = (offset: number): string => JSON.stringify({ offset });

const selectFieldsFromItem = <ItemType extends Record<string, any>>(
  item: ItemType,
  selectedFields?: (keyof ItemType)[],
): Partial<ItemType> => {
  if (!selectedFields || selectedFields.length === 0) {
    return { ...item };
  }

  return selectedFields.reduce((accumulator, field) => {
    if (field in item) {
      accumulator[field] = item[field];
    }
    return accumulator;
  }, {} as Partial<ItemType>);
};

/**
 * In-memory data item driver for testing and local usage.
 */
export class InMemoryDataItemDBDriver<
  ItemType extends Record<string, any>,
  UniquelyIdentifyingFieldName extends keyof ItemType,
> implements DataItemDBDriver<ItemType, UniquelyIdentifyingFieldName> {
  protected items = new OrderedKeyMap<
    ItemType[UniquelyIdentifyingFieldName],
    ItemType
  >();

  constructor(
    /**
     * Driver configuration including table name and identifier settings.
     */
    protected config: DataItemDBDriverConfig<
      ItemType,
      UniquelyIdentifyingFieldName
    >,
  ) {}

  /** Synchronous native storage-index maintenance hook; no asynchronous gap around map mutation. */
  protected onItemMutation(
    _previous: ItemType | undefined,
    _next: ItemType | undefined,
  ): void {}

  /**
   * Create a new item in memory.
   * @param newItem New item payload without the identifying field.
   * @returns Generated identifier for the created item.
   */
  public createItem = async (
    newItem: Partial<Omit<ItemType, UniquelyIdentifyingFieldName>>,
  ): Promise<ItemType[UniquelyIdentifyingFieldName]> => {
    const {
      uniquelyIdentifyingFieldName,
      generateUniqueIdentifier = () => UUIDV4(),
    } = this.config;
    const newItemId = generateUniqueIdentifier(
      newItem as ItemType,
    ) as ItemType[UniquelyIdentifyingFieldName];
    const cleanNewItemWithId = {
      ...newItem,
      [uniquelyIdentifyingFieldName]: newItemId,
    } as unknown as ItemType;

    const previous = this.items.get(newItemId);
    this.items.set(newItemId, { ...cleanNewItemWithId });
    this.onItemMutation(previous, this.items.get(newItemId));

    return newItemId as ItemType[UniquelyIdentifyingFieldName];
  };

  /**
   * Read an item from memory.
   * @param uniqueIdentifier Unique identifier value for the item.
   * @param selectedFields Optional fields to select from the item.
   * @returns Item payload (partial when selected fields are used).
   */
  public readItem = async (
    uniqueIdentifier: ItemType[UniquelyIdentifyingFieldName],
    selectedFields?: (keyof ItemType)[],
  ): Promise<Partial<ItemType>> => {
    if (typeof uniqueIdentifier === "undefined") {
      throw new Error(DATA_ITEM_DB_DRIVER_ERRORS.MISSING_ID);
    }

    const item = this.items.get(uniqueIdentifier);
    if (!item) {
      throw new Error(DATA_ITEM_DB_DRIVER_ERRORS.ITEM_NOT_FOUND);
    }

    return selectFieldsFromItem(item, selectedFields);
  };

  /** Batch canonical records without allocating the full in-memory collection. */
  public readItems = async (
    ids: ItemType[UniquelyIdentifyingFieldName][],
    options?: { onRead?: () => void },
  ): Promise<
    ReadonlyMap<ItemType[UniquelyIdentifyingFieldName], Partial<ItemType>>
  > => {
    options?.onRead?.();
    const result = new Map<
      ItemType[UniquelyIdentifyingFieldName],
      Partial<ItemType>
    >();
    for (const id of ids) {
      const item = this.items.get(id);
      if (item) result.set(id, { ...item });
    }
    return result;
  };

  /**
   * Strongly consistent maintenance read.
   */
  public readItemStronglyConsistent = this.readItem;

  /**
   * Update an item in memory.
   * @param uniqueIdentifier Unique identifier value for the item.
   * @param updatedItem Partial update payload for the item.
   * @returns True when the item was updated.
   */
  public updateItem = async (
    uniqueIdentifier: ItemType[UniquelyIdentifyingFieldName],
    updatedItem: Partial<ItemType>,
    updateConfig?: TypeInfoORMUpdateConfig,
  ): Promise<boolean> => {
    const { uniquelyIdentifyingFieldName } = this.config;

    if (typeof uniqueIdentifier === "undefined") {
      throw {
        message: DATA_ITEM_DB_DRIVER_ERRORS.MISSING_UNIQUE_IDENTIFIER,
        uniquelyIdentifyingFieldName,
      };
    }

    const existing = this.items.get(uniqueIdentifier);
    const cleanUpdatedItem: Partial<ItemType> = { ...updatedItem };
    delete cleanUpdatedItem[uniquelyIdentifyingFieldName];

    const nextItem = {
      ...(existing ?? {
        [uniquelyIdentifyingFieldName]: uniqueIdentifier,
      }),
    } as ItemType;

    for (const [key, value] of Object.entries(cleanUpdatedItem)) {
      if (typeof value !== "undefined") {
        const operator = updateConfig?.fieldOperators?.[key];

        if (operator === TypeInfoORMUpdateOperators.NUMBER.INCREMENT) {
          const currentValue = (nextItem as Record<string, unknown>)[key];

          (nextItem as Record<string, unknown>)[key] =
            (typeof currentValue === "number" ? currentValue : 0) +
            (value as number);
          continue;
        }

        if (operator === TypeInfoORMUpdateOperators.NUMBER.DECREMENT) {
          const currentValue = (nextItem as Record<string, unknown>)[key];

          (nextItem as Record<string, unknown>)[key] =
            (typeof currentValue === "number" ? currentValue : 0) -
            (value as number);
          continue;
        }

        (nextItem as Record<string, unknown>)[key] = value;
      }
    }

    this.items.set(uniqueIdentifier, nextItem);
    this.onItemMutation(existing, nextItem);

    return true;
  };

  /**
   * Delete an item from memory.
   * @param uniqueIdentifier Unique identifier value for the item.
   * @returns True when the item was deleted.
   */
  public deleteItem = async (
    uniqueIdentifier: ItemType[UniquelyIdentifyingFieldName],
  ): Promise<boolean> => {
    if (typeof uniqueIdentifier === "undefined") {
      throw new Error(DATA_ITEM_DB_DRIVER_ERRORS.MISSING_ID);
    }

    const previous = this.items.get(uniqueIdentifier),
      deleted = this.items.delete(uniqueIdentifier);
    if (deleted) this.onItemMutation(previous, undefined);
    return deleted;
  };

  /** Atomic snapshot-guarded deletion for canonical maintenance. */
  public deleteItemIfUnchanged = async (
    id: ItemType[UniquelyIdentifyingFieldName],
    expected: Partial<ItemType>,
  ): Promise<boolean> => {
    const item = this.items.get(id);
    if (!item || JSON.stringify(item) !== JSON.stringify(expected))
      return false;
    const deleted = this.items.delete(id);
    if (deleted) this.onItemMutation(item, undefined);
    return deleted;
  };

  /** Native identity seek over current canonical data; never an offset. */
  public listItemsByIdentity = async ({
    limit,
    after,
  }: {
    limit: number;
    after?: string | number;
  }) => {
    const page = this.items.page({ limit, after: after as never });
    return {
      items: page.values.map((item) => ({ ...item })),
      hasMore: page.hasMore,
    };
  };

  /**
   * List items from memory.
   * @param config List configuration and criteria.
   * @param selectedFields Optional fields to select from each item.
   * @returns List results with items and cursor.
   */
  public listItems = async (
    config: ListItemsConfig,
    selectedFields?: (keyof ItemType)[],
  ): Promise<ListItemsResults<ItemType>> => {
    if (config.criteria !== undefined) validateLocalSearchCriteria(config.criteria);
    const { itemsPerPage = 10, cursor, sortFields, criteria } = config;

    const allItems = Array.from(this.items.values());
    const filteredItems = criteria
      ? (getFilterTypeInfoDataItemsBySearchCriteria(
          criteria,
          allItems as TypeInfoDataItem[],
        ) as ItemType[])
      : allItems;
    const sortedItems = getSortedItems(
      sortFields,
      filteredItems as TypeInfoDataItem[],
    ) as ItemType[];
    const offset = decodeCursor(cursor);
    const items = sortedItems
      .slice(offset, offset + itemsPerPage)
      .map((item) => selectFieldsFromItem(item, selectedFields) as ItemType);

    const nextOffset = offset + itemsPerPage;

    return {
      items,
      cursor:
        nextOffset < sortedItems.length ? encodeCursor(nextOffset) : undefined,
    };
  };
}

/**
 * The supported DB driver entry for the in-memory {@link DataItemDBDriver}.
 * */
export const InMemorySupportedDataItemDBDriverEntry: SupportedDataItemDBDriverEntry =
  {
    /**
     * @param config Driver configuration.
     * @returns In-memory driver instance.
     */
    factory: <
      ItemType extends Record<any, any>,
      UniquelyIdentifyingFieldName extends keyof ItemType,
    >(
      config: DataItemDBDriverConfig<ItemType, UniquelyIdentifyingFieldName>,
    ): DataItemDBDriver<ItemType, UniquelyIdentifyingFieldName> => {
      return new InMemoryDataItemDBDriver(config);
    },
    /**
     * @returns Type info pack for the in-memory config.
     */
    getDBSpecificConfigTypeInfo: (): TypeInfoPack => {
      return {
        entryTypeName: "InMemorySpecificConfig",
        typeInfoMap: ConfigTypeInfoMap as TypeInfoMap,
      };
    },
  };
