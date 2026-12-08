/**
 * @packageDocumentation
 *
 * DynamoDB-backed data item driver for TypeInfo ORM. Supports CRUD and list
 * operations using scans by default, with optional GSI-backed queries when the
 * first sort field is configured to act as an index name.
 */
import {
  DATA_ITEM_DB_DRIVER_ERRORS,
  DataItemDBDriver,
  DataItemDBDriverConfig,
  SupportedDataItemDBDriverEntry,
} from "./common/Types";
import {
  BatchGetItemCommand,
  type BatchGetItemCommandInput,
  DeleteItemCommand,
  DynamoDBClient,
  DynamoDBClientConfig,
  GetItemCommand,
  PutItemCommand,
  QueryCommand,
  QueryCommandInput,
  QueryCommandOutput,
  ScanCommand,
  ScanCommandInput,
  ScanCommandOutput,
  UpdateItemCommand,
} from "@aws-sdk/client-dynamodb";
import { convertToAttr, marshall, unmarshall } from "@aws-sdk/util-dynamodb";
import { v4 as UUIDV4 } from "uuid";
import {
  TypeInfoDataItem,
  TypeInfoMap,
  TypeInfoPack,
} from "../../../common/TypeParsing/TypeInfo";
import {
  TypeInfoORMUpdateConfig,
  TypeInfoORMUpdateOperators,
} from "../../../common/TypeInfoORM";
import {
  ComparisonOperators,
  ListItemsConfig,
  ListItemsResults,
  SearchCriteria,
} from "../../../common/SearchTypes";
import {
  getFilterTypeInfoDataItemsBySearchCriteria,
  getSortedItems,
} from "../../../common/SearchUtils";
import { validateLocalSearchCriteria } from "../../../common/SearchValidation";
import ConfigTypeInfoMap from "./DynamoDBDataItemDBDriver/ConfigTypeInfoMap.json";
import type { DynamoDBSpecificConfig } from "./DynamoDBDataItemDBDriver/ConfigTypes";
import { DYNAMODB_MARSHALL_OPTIONS } from "./DynamoDBDataItemDBDriver/MarshallOptions";

/** Compile explicit scalar GSI key predicates without flattening Boolean meaning. */
const createKeyConditionExpression = (criteria: SearchCriteria) => {
  validateLocalSearchCriteria(criteria);
  const operations: Partial<Record<ComparisonOperators, string>> = {
    [ComparisonOperators.EQUALS]: "=",
    [ComparisonOperators.GREATER_THAN]: ">",
    [ComparisonOperators.GREATER_THAN_OR_EQUAL]: ">=",
    [ComparisonOperators.LESS_THAN]: "<",
    [ComparisonOperators.LESS_THAN_OR_EQUAL]: "<=",
  };
  const names: Record<string, string> = {};
  const values: Record<string, any> = {};
  let sequence = 0;
  const compile = (node: SearchCriteria): string => {
    if ("and" in node) return node.and!.map(compile).join(" AND ");
    if (!("operator" in node)) throw new Error("UNSUPPORTED_GSI_KEY_CRITERIA");
    const index = sequence++;
    const name = `#key${index}`;
    const operand = `:value${index}`;
    names[name] = node.fieldName;
    if (node.operator === ComparisonOperators.BETWEEN) {
      values[`${operand}Lower`] = node.valueOptions[0];
      values[`${operand}Upper`] = node.valueOptions[1];
      return `${name} BETWEEN ${operand}Lower AND ${operand}Upper`;
    }
    if (!operations[node.operator])
      throw new Error("UNSUPPORTED_GSI_KEY_CRITERIA");
    values[operand] = node.value;
    return `${name} ${operations[node.operator]} ${operand}`;
  };
  return {
    FilterExpression: compile(criteria),
    ExpressionAttributeNames: names,
    ExpressionAttributeValues: marshall(values, DYNAMODB_MARSHALL_OPTIONS),
  };
};

const buildUpdateExpression = (
  updatedItem: Partial<TypeInfoDataItem>,
  uniquelyIdentifyingFieldName: any,
  updateConfig?: TypeInfoORMUpdateConfig,
) => {
  const setExpressionParts: string[] = [];
  const addExpressionParts: string[] = [];
  const attributeNames: Record<string, string> = {};
  const attributeValues: Record<string, any> = {};

  for (const f in updatedItem) {
    const value = updatedItem[f];

    // IMPORTANT: DO NOT use the `uniquelyIdentifyingFieldName`.
    if (f !== uniquelyIdentifyingFieldName && typeof value !== "undefined") {
      const placeholderName = `#${f}`;
      const placeholderValue = `:${f}`;
      const operator = updateConfig?.fieldOperators?.[f];

      attributeNames[placeholderName] = f;
      attributeValues[placeholderValue] = convertToAttr(
        value,
        DYNAMODB_MARSHALL_OPTIONS,
      );

      if (operator === TypeInfoORMUpdateOperators.NUMBER.INCREMENT) {
        addExpressionParts.push(`${placeholderName} ${placeholderValue}`);
        continue;
      }

      if (operator === TypeInfoORMUpdateOperators.NUMBER.DECREMENT) {
        const decrementPlaceholderValue = `:${f}_decrement`;

        addExpressionParts.push(
          `${placeholderName} ${decrementPlaceholderValue}`,
        );
        attributeValues[decrementPlaceholderValue] = convertToAttr(
          -(value as number),
          DYNAMODB_MARSHALL_OPTIONS,
        );
        continue;
      }

      setExpressionParts.push(`${placeholderName} = ${placeholderValue}`);
    }
  }

  const expressionParts: string[] = [];

  if (setExpressionParts.length > 0) {
    expressionParts.push(`SET ${setExpressionParts.join(", ")}`);
  }

  if (addExpressionParts.length > 0) {
    expressionParts.push(`ADD ${addExpressionParts.join(", ")}`);
  }

  return {
    UpdateExpression: expressionParts.join(" "),
    ExpressionAttributeNames: attributeNames,
    ExpressionAttributeValues: attributeValues,
  };
};

const buildSelectedFieldParams = <ItemType extends Record<string, any>>(
  selectedFields?: (keyof ItemType)[],
) => {
  const selectedFieldParams =
    typeof (selectedFields ?? false) && Array.isArray(selectedFields)
      ? {
          ExpressionAttributeNames: selectedFields.reduce(
            (acc: Record<string, string>, field) => {
              const fieldAsString = String(field);

              acc[`#${fieldAsString}`] = fieldAsString;

              return acc;
            },
            {} as Record<string, string>,
          ) as Record<string, string>,
          ProjectionExpression: selectedFields
            .map((field) => `#${String(field)}`)
            .join(", "),
        }
      : {};

  return selectedFieldParams;
};

/**
 * A {@link DataItemDBDriver} that uses DynamoDB as its database.
 * */
export class DynamoDBDataItemDBDriver<
  ItemType extends Record<string, any>,
  UniquelyIdentifyingFieldName extends keyof ItemType,
> implements DataItemDBDriver<ItemType, UniquelyIdentifyingFieldName> {
  protected dynamoDBClient: DynamoDBClient;
  protected specificConfig: DynamoDBSpecificConfig;

  /**
   * @param config Driver configuration including DynamoDB client settings.
   */
  constructor(
    /**
     * Driver configuration including table name and DynamoDB config.
     */
    protected config: DataItemDBDriverConfig<
      ItemType,
      UniquelyIdentifyingFieldName
    >,
  ) {
    const { dbSpecificConfig } = config;
    const { useFirstSortFieldAsIndexName, ...clientConfig } =
      (dbSpecificConfig ?? {}) as DynamoDBSpecificConfig;

    this.specificConfig = {
      useFirstSortFieldAsIndexName,
    };

    this.dynamoDBClient = new DynamoDBClient(
      clientConfig as DynamoDBClientConfig,
    );
  }

  /**
   * Create an item in the database.
   * @returns Generated identifier for the created item.
   */
  public createItem = async (
    /**
     * New item payload without the identifying field.
     */
    newItem: Partial<Omit<ItemType, UniquelyIdentifyingFieldName>>,
  ): Promise<ItemType[UniquelyIdentifyingFieldName]> => {
    const {
      tableName,
      uniquelyIdentifyingFieldName,
      generateUniqueIdentifier = () => UUIDV4(),
    } = this.config;
    const newItemId = generateUniqueIdentifier(newItem as ItemType);
    const cleanNewItemWithId: ItemType = {
      ...newItem,
      [uniquelyIdentifyingFieldName]: newItemId,
    } as any;
    const command = new PutItemCommand({
      TableName: tableName,
      Item: marshall(cleanNewItemWithId, DYNAMODB_MARSHALL_OPTIONS),
    });

    await this.dynamoDBClient.send(command);

    return newItemId as ItemType[UniquelyIdentifyingFieldName];
  };

  /**
   * Read an item from the database.
   * @returns Item payload (partial when selected fields are used).
   */
  public readItem = async (
    /**
     * Unique identifier value for the item.
     */
    uniqueIdentifier: ItemType[UniquelyIdentifyingFieldName],
    /**
     * Optional fields to select from the item.
     */
    selectedFields?: (keyof ItemType)[],
  ): Promise<Partial<ItemType>> => {
    const { tableName, uniquelyIdentifyingFieldName } = this.config;
    const selectedFieldParams = buildSelectedFieldParams(selectedFields);
    const command = new GetItemCommand({
      TableName: tableName,
      Key: marshall(
        {
          [uniquelyIdentifyingFieldName]: uniqueIdentifier,
        },
        DYNAMODB_MARSHALL_OPTIONS,
      ),
      ...selectedFieldParams,
    });
    const { Item } = await this.dynamoDBClient.send(command);

    if (typeof Item === "undefined") {
      throw new Error(DATA_ITEM_DB_DRIVER_ERRORS.ITEM_NOT_FOUND);
    } else {
      const cleanItem = unmarshall(Item) as ItemType;

      return cleanItem;
    }
  };

  /** BatchGet canonical records in bounded chunks with bounded unprocessed-key retries. */
  public readItems = async (
    ids: ItemType[UniquelyIdentifyingFieldName][],
    options?: { onRead?: () => void },
  ): Promise<
    ReadonlyMap<ItemType[UniquelyIdentifyingFieldName], Partial<ItemType>>
  > => {
    const { tableName, uniquelyIdentifyingFieldName } = this.config;
    const result = new Map<
      ItemType[UniquelyIdentifyingFieldName],
      Partial<ItemType>
    >();
    const unique = Array.from(new Set(ids));
    for (let start = 0; start < unique.length; start += 100) {
      let pending: NonNullable<BatchGetItemCommandInput["RequestItems"]> = {
        [tableName]: {
          Keys: unique
            .slice(start, start + 100)
            .map((id) =>
              marshall(
                { [uniquelyIdentifyingFieldName]: id },
                DYNAMODB_MARSHALL_OPTIONS,
              ),
            ),
        },
      };
      for (let attempt = 0; Object.keys(pending).length; attempt++) {
        if (attempt >= 5)
          throw new Error("CANONICAL_BATCH_READ_RETRIES_EXHAUSTED");
        options?.onRead?.();
        const page = await this.dynamoDBClient.send(
          new BatchGetItemCommand({ RequestItems: pending }),
        );
        for (const value of page.Responses?.[tableName] ?? []) {
          const item = unmarshall(value) as ItemType;
          result.set(item[uniquelyIdentifyingFieldName], item);
        }
        pending = Object.fromEntries(
          Object.entries(page.UnprocessedKeys ?? {}).filter(
            ([, value]) => value.Keys?.length,
          ),
        );
      }
    }
    return result;
  };

  /**
   * Read an item using DynamoDB strong consistency for maintenance validation.
   * @param uniqueIdentifier Unique identifier value for the item.
   * @param selectedFields Optional fields to select from the item.
   * @returns Item payload (partial when selected fields are used).
   */
  public readItemStronglyConsistent = async (
    uniqueIdentifier: ItemType[UniquelyIdentifyingFieldName],
    selectedFields?: (keyof ItemType)[],
  ): Promise<Partial<ItemType>> => {
    const { tableName, uniquelyIdentifyingFieldName } = this.config;
    const selectedFieldParams = buildSelectedFieldParams(selectedFields);
    const command = new GetItemCommand({
      TableName: tableName,
      Key: marshall(
        {
          [uniquelyIdentifyingFieldName]: uniqueIdentifier,
        },
        DYNAMODB_MARSHALL_OPTIONS,
      ),
      ConsistentRead: true,
      ...selectedFieldParams,
    });
    const { Item } = await this.dynamoDBClient.send(command);

    if (typeof Item === "undefined") {
      throw new Error(DATA_ITEM_DB_DRIVER_ERRORS.ITEM_NOT_FOUND);
    }

    return unmarshall(Item) as ItemType;
  };

  /**
   * Update an item in the database.
   * @returns True when an item was updated.
   */
  public updateItem = async (
    /**
     * Unique identifier value for the item.
     */
    uniqueIdentifier: ItemType[UniquelyIdentifyingFieldName],
    /**
     * Partial update payload for the item.
     */
    updatedItem: Partial<ItemType>,
    updateConfig?: TypeInfoORMUpdateConfig,
  ): Promise<boolean> => {
    const { tableName, uniquelyIdentifyingFieldName } = this.config;
    const {
      [uniquelyIdentifyingFieldName]: _unusedUniqueIdentifier,
      ...cleanUpdatedItem
    }: ItemType = updatedItem as ItemType;

    if (typeof uniqueIdentifier !== "undefined") {
      const command = new UpdateItemCommand({
        TableName: tableName,
        Key: marshall(
          {
            [uniquelyIdentifyingFieldName]: uniqueIdentifier,
          },
          DYNAMODB_MARSHALL_OPTIONS,
        ),
        ReturnValues: "ALL_NEW",
        ...buildUpdateExpression(
          cleanUpdatedItem,
          uniquelyIdentifyingFieldName,
          updateConfig,
        ),
      });
      const { Attributes } = await this.dynamoDBClient.send(command);

      return !!Attributes;
    } else {
      throw {
        message: DATA_ITEM_DB_DRIVER_ERRORS.MISSING_UNIQUE_IDENTIFIER,
        uniquelyIdentifyingFieldName,
      };
    }
  };

  /**
   * Delete an item from the database.
   * @returns True when an item was deleted.
   */
  public deleteItem = async (
    /**
     * Unique identifier value for the item.
     */
    uniqueIdentifier: ItemType[UniquelyIdentifyingFieldName],
  ): Promise<boolean> => {
    const { tableName, uniquelyIdentifyingFieldName } = this.config;
    const command = new DeleteItemCommand({
      TableName: tableName,
      Key: marshall(
        {
          [uniquelyIdentifyingFieldName]: uniqueIdentifier,
        },
        DYNAMODB_MARSHALL_OPTIONS,
      ),
      ReturnValues: "ALL_OLD",
    });
    const { Attributes } = await this.dynamoDBClient.send(command);

    return !!Attributes;
  };

  /**
   * List items from the database.
   * @returns List results with items and cursor.
   */
  public listItems = async (
    /**
     * List configuration and criteria.
     */
    config: ListItemsConfig,
    /**
     * Optional fields to select from each item.
     */
    selectedFields?: (keyof ItemType)[],
  ): Promise<ListItemsResults<ItemType>> => {
    const { tableName } = this.config;
    const { itemsPerPage = 10, cursor, sortFields, criteria } = config;
    const {
      ProjectionExpression,
      ExpressionAttributeNames: selectFieldParamsAttributeNames,
    } = buildSelectedFieldParams(criteria ? undefined : selectedFields);
    const {
      FilterExpression,
      ExpressionAttributeNames,
      ExpressionAttributeValues,
    } =
      this.specificConfig.useFirstSortFieldAsIndexName &&
      sortFields?.[0]?.field &&
      criteria
        ? createKeyConditionExpression(criteria)
        : {};
    if (criteria !== undefined) validateLocalSearchCriteria(criteria);
    const primarySortField = sortFields?.[0];
    const indexName = this.specificConfig.useFirstSortFieldAsIndexName
      ? primarySortField?.field
      : undefined;
    // IMPORTANT: DynamoDB is VERY particular about whether to include
    // properties, AT ALL, based on expressions being used.
    const params: ScanCommandInput = {
      TableName: tableName,
      Select:
        !criteria && selectedFields && selectedFields.length > 0
          ? "SPECIFIC_ATTRIBUTES"
          : "ALL_ATTRIBUTES",
      ...(ProjectionExpression
        ? {
            ProjectionExpression: ProjectionExpression,
          }
        : {}),
      ...(FilterExpression
        ? {
            FilterExpression,
          }
        : {}),
      ...(FilterExpression
        ? {
            ExpressionAttributeNames: {
              ...selectFieldParamsAttributeNames,
              ...ExpressionAttributeNames,
            },
          }
        : ProjectionExpression
          ? {
              ExpressionAttributeNames: {
                ...selectFieldParamsAttributeNames,
              },
            }
          : {}),
      ...(FilterExpression
        ? {
            ExpressionAttributeValues,
          }
        : {}),
    };
    let structuredCursor: ScanCommandInput["ExclusiveStartKey"] = undefined;

    if (typeof cursor === "string") {
      try {
        structuredCursor = marshall(
          JSON.parse(cursor) as Record<string, any>,
          DYNAMODB_MARSHALL_OPTIONS,
        );
      } catch (error) {
        throw {
          message: DATA_ITEM_DB_DRIVER_ERRORS.INVALID_CURSOR,
          cursor,
        };
      }
    }

    const commandInput = indexName
      ? ({
          ...params,
          FilterExpression: undefined,
          IndexName: indexName,
          KeyConditionExpression: FilterExpression,
          ExclusiveStartKey: structuredCursor,
          Limit: itemsPerPage,
          ScanIndexForward: !primarySortField?.reverse,
        } satisfies QueryCommandInput)
      : ({
          ...params,
          ExclusiveStartKey: structuredCursor,
          Limit: itemsPerPage,
        } satisfies ScanCommandInput);
    const command = indexName
      ? new QueryCommand(commandInput)
      : new ScanCommand(commandInput);
    const { Items = [], LastEvaluatedKey } = (await this.dynamoDBClient.send(
      command,
    )) as QueryCommandOutput | ScanCommandOutput;
    const unmarshalledItems = Items.map((item) => unmarshall(item) as ItemType);

    // Query results arrive in GSI order; scans still require in-memory sorting.
    const matchingItems = criteria
      ? getFilterTypeInfoDataItemsBySearchCriteria(criteria, unmarshalledItems)
      : unmarshalledItems;
    const sortedItems = indexName
      ? matchingItems
      : getSortedItems(sortFields, matchingItems);
    const projectedItems =
      criteria && selectedFields?.length
        ? sortedItems.map((item) =>
            Object.fromEntries(
              selectedFields
                .filter((field) => field in item)
                .map((field) => [field, (item as ItemType)[field]]),
            ),
          )
        : sortedItems;

    return {
      items: projectedItems as ItemType[],
      cursor: LastEvaluatedKey
        ? JSON.stringify(unmarshall(LastEvaluatedKey))
        : undefined,
    };
  };
}

/**
 * The supported DB driver entry for the DynamoDB {@link DataItemDBDriver}.
 * */
export const DynamoDBSupportedDataItemDBDriverEntry: SupportedDataItemDBDriverEntry =
  {
    /**
     * @param config Driver configuration.
     * @returns DynamoDB-backed driver instance.
     */
    factory: <
      ItemType extends Record<any, any>,
      UniquelyIdentifyingFieldName extends keyof ItemType,
    >(
      config: DataItemDBDriverConfig<ItemType, UniquelyIdentifyingFieldName>,
    ): DataItemDBDriver<ItemType, UniquelyIdentifyingFieldName> => {
      return new DynamoDBDataItemDBDriver(config);
    },
    /**
     * @returns Type info pack for the DynamoDB-specific config.
     */
    getDBSpecificConfigTypeInfo: (): TypeInfoPack => {
      return {
        entryTypeName: "DynamoDBSpecificConfig",
        typeInfoMap: ConfigTypeInfoMap as TypeInfoMap,
      };
    },
  };
