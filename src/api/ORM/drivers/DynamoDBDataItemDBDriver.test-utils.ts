import { deepStrictEqual, ok, strictEqual } from "node:assert/strict";
import { TypeInfoORMUpdateOperators } from "../../../common/TypeInfoORM";
import {
  DeleteItemCommand,
  GetItemCommand,
  PutItemCommand,
  QueryCommand,
  ScanCommand,
  UpdateItemCommand,
} from "@aws-sdk/client-dynamodb";
import { marshall, unmarshall } from "@aws-sdk/util-dynamodb";
import { DynamoDBDataItemDBDriver } from "./DynamoDBDataItemDBDriver";
import { ComparisonOperators } from "../../../common/SearchTypes";
import { DATA_ITEM_DB_DRIVER_ERRORS } from "./common/Types";
import { SEARCH_VALIDATION_ERRORS } from "../../../common/SearchValidation";

type TestItem = {
  id: string;
  name: string;
  age: number;
  status?: string;
  tags?: string[];
  metadata?: {
    label: string;
    optional?: string;
  };
};

const buildDriver = (useFirstSortFieldAsIndexName = false) => {
  let counter = 0;
  const store = new Map<string, TestItem>();
  let lastScanInput: ScanCommand["input"] | undefined;
  let lastQueryInput: QueryCommand["input"] | undefined;

  const driver = new DynamoDBDataItemDBDriver<TestItem, "id">({
    tableName: "TestItems",
    uniquelyIdentifyingFieldName: "id",
    generateUniqueIdentifier: () => `item-${++counter}`,
    dbSpecificConfig: {
      useFirstSortFieldAsIndexName,
    },
  });

  const client = (driver as any).dynamoDBClient as {
    send: (command: unknown) => Promise<any>;
  };

  const applyProjection = (
    item: TestItem,
    projectionExpression?: string,
    attributeNames?: Record<string, string>,
  ) => {
    if (!projectionExpression || !attributeNames) {
      return item;
    }

    const fields = projectionExpression
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean)
      .map((placeholder) => attributeNames[placeholder])
      .filter(Boolean);
    const projected: Partial<TestItem> = {};

    fields.forEach((field) => {
      (projected as any)[field] = item[field as keyof TestItem];
    });

    return projected;
  };

  const parseFilterExpression = (
    item: TestItem,
    expression?: string,
    attributeNames?: Record<string, string>,
    attributeValues?: Record<string, any>,
  ) => {
    if (!expression || !attributeNames || !attributeValues) {
      return true;
    }

    const hasOr = expression.includes(" OR ");
    const parts = expression.split(hasOr ? " OR " : " AND ");
    const evaluate = (part: string) => {
      const inMatch = part.match(/^(#[^\s]+)\s+IN\s+\(([^)]+)\)$/);

      if (inMatch) {
        const [, namePlaceholder, valuePlaceholderList] = inMatch;
        const fieldName = attributeNames[namePlaceholder];
        const values = valuePlaceholderList
          .split(",")
          .map((placeholder) => attributeValues[placeholder.trim()]);

        return values.includes((item as any)[fieldName]);
      }

      if (part.includes(" >= ")) {
        const [namePlaceholder, valuePlaceholder] = part.split(" >= ");
        const fieldName = attributeNames[namePlaceholder.trim()];
        const value = attributeValues[valuePlaceholder.trim()];
        return (item as any)[fieldName] >= value;
      }

      if (part.includes(" <= ")) {
        const [namePlaceholder, valuePlaceholder] = part.split(" <= ");
        const fieldName = attributeNames[namePlaceholder.trim()];
        const value = attributeValues[valuePlaceholder.trim()];
        return (item as any)[fieldName] <= value;
      }

      if (part.includes(" = ")) {
        const [namePlaceholder, valuePlaceholder] = part.split(" = ");
        const fieldName = attributeNames[namePlaceholder.trim()];
        const value = attributeValues[valuePlaceholder.trim()];
        return (item as any)[fieldName] === value;
      }

      return true;
    };

    return hasOr ? parts.some(evaluate) : parts.every(evaluate);
  };

  client.send = async (command: any) => {
    if (command instanceof PutItemCommand) {
      const item = unmarshall(command.input.Item as any) as TestItem;
      store.set(item.id, item);
      return {};
    }

    if (command instanceof GetItemCommand) {
      const key = unmarshall(command.input.Key as any) as { id: string };
      const item = store.get(key.id);
      if (!item) {
        return {};
      }
      const projected = applyProjection(
        item,
        command.input.ProjectionExpression,
        command.input.ExpressionAttributeNames,
      );
      return { Item: marshall(projected) };
    }

    if (command instanceof UpdateItemCommand) {
      const key = unmarshall(command.input.Key as any) as { id: string };
      const item = store.get(key.id);
      if (!item) {
        return {};
      }
      const updateExpression = command.input.UpdateExpression ?? "";
      const updates = updateExpression.replace(/^SET\s+/i, "").split(",");
      const attributeValues = command.input.ExpressionAttributeValues
        ? unmarshall(command.input.ExpressionAttributeValues as any)
        : {};
      const attributeNames = command.input.ExpressionAttributeNames ?? {};

      updates.forEach((update) => {
        const [namePlaceholder, valuePlaceholder] = update
          .split("=")
          .map((s) => s.trim());
        const fieldName = attributeNames[namePlaceholder];
        if (!fieldName) {
          return;
        }
        const value = attributeValues[valuePlaceholder];
        (item as any)[fieldName] = value;
      });

      store.set(item.id, item);
      return { Attributes: marshall(item) };
    }

    if (command instanceof DeleteItemCommand) {
      const key = unmarshall(command.input.Key as any) as { id: string };
      const item = store.get(key.id);
      if (!item) {
        return {};
      }
      store.delete(key.id);
      return { Attributes: marshall(item) };
    }

    if (command instanceof ScanCommand) {
      lastScanInput = command.input;
      const attributeValues = command.input.ExpressionAttributeValues
        ? unmarshall(command.input.ExpressionAttributeValues as any)
        : undefined;
      const attributeNames = command.input.ExpressionAttributeNames;
      const projectionExpression = command.input.ProjectionExpression;
      const limit = command.input.Limit ?? Infinity;
      const exclusiveStartKey = command.input.ExclusiveStartKey
        ? (unmarshall(command.input.ExclusiveStartKey as any) as { id: string })
        : undefined;
      const items = Array.from(store.values());
      const startIndex = exclusiveStartKey
        ? items.findIndex((item) => item.id === exclusiveStartKey.id) + 1
        : 0;
      const filtered = items.filter((item) =>
        parseFilterExpression(
          item,
          command.input.FilterExpression,
          attributeNames,
          attributeValues,
        ),
      );
      const page = filtered.slice(startIndex, startIndex + limit);
      const lastItem = page[page.length - 1];
      const lastEvaluatedKey =
        filtered.length > startIndex + page.length && lastItem
          ? marshall({ id: lastItem.id })
          : undefined;

      return {
        Items: page.map((item) =>
          marshall(applyProjection(item, projectionExpression, attributeNames)),
        ),
        LastEvaluatedKey: lastEvaluatedKey,
      };
    }

    if (command instanceof QueryCommand) {
      lastQueryInput = command.input;
      const attributeValues = command.input.ExpressionAttributeValues
        ? unmarshall(command.input.ExpressionAttributeValues as any)
        : undefined;
      const attributeNames = command.input.ExpressionAttributeNames;
      const projectionExpression = command.input.ProjectionExpression;
      const limit = command.input.Limit ?? Infinity;
      const exclusiveStartKey = command.input.ExclusiveStartKey
        ? (unmarshall(command.input.ExclusiveStartKey as any) as { id: string })
        : undefined;
      const indexName = command.input.IndexName;
      const items = Array.from(store.values());
      const sorted = indexName
        ? [...items].sort((a, b) => {
            const left = (a as any)[indexName];
            const right = (b as any)[indexName];

            if (left === right) {
              return 0;
            }

            if (left === undefined) {
              return -1;
            }

            if (right === undefined) {
              return 1;
            }

            return left < right ? -1 : 1;
          })
        : items;
      const ordered =
        command.input.ScanIndexForward === false ? sorted.reverse() : sorted;
      const filtered = ordered.filter((item) =>
        parseFilterExpression(
          item,
          command.input.KeyConditionExpression,
          attributeNames,
          attributeValues,
        ),
      );
      const startIndex = exclusiveStartKey
        ? filtered.findIndex((item) => item.id === exclusiveStartKey.id) + 1
        : 0;
      const page = filtered.slice(startIndex, startIndex + limit);
      const lastItem = page[page.length - 1];
      const lastEvaluatedKey =
        filtered.length > startIndex + page.length && lastItem
          ? marshall({ id: lastItem.id })
          : undefined;

      return {
        Items: page.map((item) =>
          marshall(applyProjection(item, projectionExpression, attributeNames)),
        ),
        LastEvaluatedKey: lastEvaluatedKey,
      };
    }

    return {};
  };

  return {
    driver,
    getLastScanInput: () => lastScanInput,
    getLastQueryInput: () => lastQueryInput,
  };
};

const runDynamoDBDataItemDriverInOperatorScenario = async () => {
  const { driver, getLastScanInput } = buildDriver();

  await driver.createItem({ name: "Alpha", age: 35, status: "active" });
  await driver.createItem({ name: "Beta", age: 29, status: "archived" });
  await driver.createItem({ name: "Gamma", age: 42, status: "active" });
  await driver.createItem({ name: "Delta", age: 24, status: "pending" });

  const canonicalResults = await driver.listItems({
    itemsPerPage: 10,
    criteria: {
      and: [
        {
          fieldName: "status",
          operator: ComparisonOperators.IN,
          valueOptions: ["active", "archived"],
        },
      ],
    },
  });
  const canonicalInput = getLastScanInput();
  const canonicalValues = canonicalInput?.ExpressionAttributeValues
    ? unmarshall(canonicalInput.ExpressionAttributeValues as any)
    : undefined;

  const combinedResults = await driver.listItems({
    itemsPerPage: 10,
    criteria: {
      and: [
        {
          fieldName: "status",
          operator: ComparisonOperators.IN,
          valueOptions: ["active", "archived"],
        },
        {
          fieldName: "age",
          operator: ComparisonOperators.GREATER_THAN_OR_EQUAL,
          value: 35,
        },
      ],
    },
  });
  const combinedInput = getLastScanInput();

  const {
    driver: emptyCandidatesDriver,
    getLastScanInput: getEmptyCandidatesScanInput,
  } = buildDriver();
  let emptyCandidatesError: string | undefined;

  try {
    await emptyCandidatesDriver.listItems({
      itemsPerPage: 10,
      criteria: {
        and: [
          {
            fieldName: "status",
            operator: ComparisonOperators.IN,
            valueOptions: [],
          },
        ],
      },
    });
  } catch (error: any) {
    emptyCandidatesError = error?.message ?? String(error);
  }

  return {
    canonicalExpression: canonicalInput?.FilterExpression,
    canonicalValues,
    canonicalIds: canonicalResults.items.map((item) => item.id),
    combinedExpression: combinedInput?.FilterExpression,
    combinedIds: combinedResults.items.map((item) => item.id),
    emptyCandidatesError,
    emptyCandidatesCommandSent:
      typeof getEmptyCandidatesScanInput() !== "undefined",
  };
};

const runDynamoDBDataItemDriverUndefinedCreateScenario = async () => {
  const { driver } = buildDriver();
  const id = await driver.createItem({
    name: "Optional",
    age: 1,
    status: undefined,
  });
  const item = await driver.readItem(id);

  return Object.keys(item).sort();
};

const runDynamoDBDataItemDriverUndefinedFilterValueInternalScenario =
  async () => {
    const { driver, getLastScanInput } = buildDriver();

    await driver.listItems({
      itemsPerPage: 10,
      criteria: {
        and: [
          {
            fieldName: "metadata",
            operator: ComparisonOperators.EQUALS,
            value: {
              label: "kept",
              optional: undefined,
            },
          },
        ],
      },
    });

    const input = getLastScanInput();
    const values = input?.ExpressionAttributeValues
      ? unmarshall(input.ExpressionAttributeValues as any)
      : undefined;

    return values?.[":metadata"];
  };

const runDynamoDBDataItemDriverScenario = async () => {
  const { driver, getLastScanInput, getLastQueryInput } = buildDriver();
  const {
    driver: indexedSortDriver,
    getLastQueryInput: getIndexedSortQueryInput,
  } = buildDriver(true);

  const id1 = await driver.createItem({
    name: "Alpha",
    age: 35,
    status: "active",
  });
  const id2 = await driver.createItem({
    name: "Beta",
    age: 29,
    status: "archived",
  });
  const id3 = await driver.createItem({
    name: "Gamma",
    age: 42,
    status: "active",
  });

  const readSelected = await driver.readItem(id1, ["id", "name"]);
  await driver.updateItem(id1, { name: "Alpha+" });
  await driver.updateItem(id1, { tags: ["friendly", "quiet"] });
  await driver.updateItem(id1, {
    metadata: {
      label: "kept",
      optional: undefined,
    },
  });
  const afterUpdate = await driver.readItem(id1);

  const filtered = await driver.listItems({
    itemsPerPage: 10,
    criteria: {
      and: [
        {
          fieldName: "age",
          operator: ComparisonOperators.GREATER_THAN_OR_EQUAL,
          value: 30,
        },
        {
          fieldName: "status",
          operator: ComparisonOperators.EQUALS,
          value: "active",
        },
      ],
    },
  });
  const filteredScanInput = getLastScanInput();

  const inMemorySortedAsc = await driver.listItems({
    itemsPerPage: 10,
    sortFields: [{ field: "age" }, { field: "name", reverse: true }],
    criteria: {
      and: [
        {
          fieldName: "age",
          operator: ComparisonOperators.GREATER_THAN_OR_EQUAL,
          value: 29,
        },
      ],
    },
  });
  const inMemorySortedAscQueryInput = getLastQueryInput();

  const inMemorySortedDesc = await driver.listItems({
    itemsPerPage: 10,
    sortFields: [{ field: "age", reverse: true }],
    criteria: {
      and: [
        {
          fieldName: "age",
          operator: ComparisonOperators.GREATER_THAN_OR_EQUAL,
          value: 29,
        },
      ],
    },
  });
  const inMemorySortedDescQueryInput = getLastQueryInput();

  await indexedSortDriver.createItem({
    name: "Alpha",
    age: 35,
    status: "active",
  });
  await indexedSortDriver.createItem({
    name: "Beta",
    age: 29,
    status: "archived",
  });
  await indexedSortDriver.createItem({
    name: "Gamma",
    age: 42,
    status: "active",
  });

  const querySortedAsc = await indexedSortDriver.listItems({
    itemsPerPage: 10,
    sortFields: [{ field: "age" }, { field: "name", reverse: true }],
    criteria: {
      and: [
        {
          fieldName: "age",
          operator: ComparisonOperators.GREATER_THAN_OR_EQUAL,
          value: 29,
        },
      ],
    },
  });
  const queryAscInput = getIndexedSortQueryInput();

  const querySortedDesc = await indexedSortDriver.listItems({
    itemsPerPage: 10,
    sortFields: [{ field: "age", reverse: true }],
    criteria: {
      and: [
        {
          fieldName: "age",
          operator: ComparisonOperators.GREATER_THAN_OR_EQUAL,
          value: 29,
        },
      ],
    },
  });
  const queryDescInput = getIndexedSortQueryInput();

  const page1 = await driver.listItems({ itemsPerPage: 2 });
  const page2 = await driver.listItems({
    itemsPerPage: 2,
    cursor: page1.cursor,
  });

  const listSelected = await driver.listItems({ itemsPerPage: 3 }, ["id"]);

  const deleteResult = await driver.deleteItem(id2);
  let missingReadError: string | undefined;
  try {
    await driver.readItem(id2);
  } catch (error: any) {
    missingReadError = error?.message ?? String(error);
  }

  let invalidCursorError: string | undefined;
  try {
    await driver.listItems({ itemsPerPage: 2, cursor: "not-json" });
  } catch (error: any) {
    invalidCursorError = error?.message ?? String(error);
  }

  const expressionValues = filteredScanInput?.ExpressionAttributeValues
    ? unmarshall(filteredScanInput.ExpressionAttributeValues as any)
    : undefined;

  return {
    createdIds: [id1, id2, id3],
    readSelected,
    afterUpdate: {
      name: afterUpdate.name,
      age: afterUpdate.age,
      tags: afterUpdate.tags,
      metadata: afterUpdate.metadata,
    },
    filteredIds: filtered.items.map((item) => item.id),
    page1Ids: page1.items.map((item) => item.id),
    page2Ids: page2.items.map((item) => item.id),
    listSelectedKeys: listSelected.items.map((item) =>
      Object.keys(item).sort(),
    ),
    deleteResult,
    missingReadError,
    invalidCursorError,
    listFilterExpression: filteredScanInput?.FilterExpression,
    listFilterAttributeNames: filteredScanInput?.ExpressionAttributeNames,
    listFilterAttributeValues: expressionValues,
    inMemorySortedAscIds: inMemorySortedAsc.items.map((item) => item.id),
    inMemorySortedDescIds: inMemorySortedDesc.items.map((item) => item.id),
    inMemorySortQueryInputUsed:
      typeof inMemorySortedAscQueryInput !== "undefined",
    inMemorySortDescQueryInputUsed:
      typeof inMemorySortedDescQueryInput !== "undefined",
    querySortedAscIds: querySortedAsc.items.map((item) => item.id),
    querySortedDescIds: querySortedDesc.items.map((item) => item.id),
    queryIndexName: queryAscInput?.IndexName,
    queryKeyConditionExpression: queryAscInput?.KeyConditionExpression,
    queryScanIndexForwardAsc: queryAscInput?.ScanIndexForward,
    queryScanIndexForwardDesc: queryDescInput?.ScanIndexForward,
    missingReadErrorExpected: DATA_ITEM_DB_DRIVER_ERRORS.ITEM_NOT_FOUND,
    invalidCursorErrorExpected: DATA_ITEM_DB_DRIVER_ERRORS.INVALID_CURSOR,
  };
};

export const runDynamoDBDataItemDriverUndefinedFilterValueScenario =
  async () => {
    try {
      await runDynamoDBDataItemDriverUndefinedFilterValueInternalScenario();
      return "accepted";
    } catch (error: any) {
      return error.message;
    }
  };

export const runDynamoDBDataItemDriverUndefinedCreateKeysScenario = async () =>
  runDynamoDBDataItemDriverUndefinedCreateScenario();

export const runDynamoDBDataItemDriverCreatedIdsScenario = async () =>
  (await runDynamoDBDataItemDriverScenario()).createdIds;

export const runDynamoDBDataItemDriverReadSelectedScenario = async () =>
  (await runDynamoDBDataItemDriverScenario()).readSelected;

export const runDynamoDBDataItemDriverAfterUpdateScenario = async () =>
  (await runDynamoDBDataItemDriverScenario()).afterUpdate;

export const runDynamoDBDataItemDriverFilteredIdsScenario = async () =>
  (await runDynamoDBDataItemDriverScenario()).filteredIds;

export const runDynamoDBDataItemDriverPage1IdsScenario = async () =>
  (await runDynamoDBDataItemDriverScenario()).page1Ids;

export const runDynamoDBDataItemDriverPage2IdsScenario = async () =>
  (await runDynamoDBDataItemDriverScenario()).page2Ids;

export const runDynamoDBDataItemDriverListSelectedKeysScenario = async () =>
  (await runDynamoDBDataItemDriverScenario()).listSelectedKeys;

export const runDynamoDBDataItemDriverDeleteResultScenario = async () =>
  (await runDynamoDBDataItemDriverScenario()).deleteResult;

export const runDynamoDBDataItemDriverMissingReadErrorScenario = async () =>
  (await runDynamoDBDataItemDriverScenario()).missingReadError;

export const runDynamoDBDataItemDriverInvalidCursorErrorScenario = async () =>
  (await runDynamoDBDataItemDriverScenario()).invalidCursorError;

export const runDynamoDBDataItemDriverListFilterExpressionScenario = async () =>
  (await runDynamoDBDataItemDriverScenario()).listFilterExpression;

export const runDynamoDBDataItemDriverListFilterAttributeNamesScenario =
  async () =>
    (await runDynamoDBDataItemDriverScenario()).listFilterAttributeNames;

export const runDynamoDBDataItemDriverListFilterAttributeValuesScenario =
  async () =>
    (await runDynamoDBDataItemDriverScenario()).listFilterAttributeValues;

export const runDynamoDBDataItemDriverQuerySortedAscIdsScenario = async () =>
  (await runDynamoDBDataItemDriverScenario()).querySortedAscIds;

export const runDynamoDBDataItemDriverQuerySortedDescIdsScenario = async () =>
  (await runDynamoDBDataItemDriverScenario()).querySortedDescIds;

export const runDynamoDBDataItemDriverInMemorySortedAscIdsScenario = async () =>
  (await runDynamoDBDataItemDriverScenario()).inMemorySortedAscIds;

export const runDynamoDBDataItemDriverInMemorySortedDescIdsScenario =
  async () => (await runDynamoDBDataItemDriverScenario()).inMemorySortedDescIds;

export const runDynamoDBDataItemDriverInMemorySortQueryInputUsedScenario =
  async () =>
    (await runDynamoDBDataItemDriverScenario()).inMemorySortQueryInputUsed;

export const runDynamoDBDataItemDriverInMemorySortDescQueryInputUsedScenario =
  async () =>
    (await runDynamoDBDataItemDriverScenario()).inMemorySortDescQueryInputUsed;

export const runDynamoDBDataItemDriverQueryIndexNameScenario = async () =>
  (await runDynamoDBDataItemDriverScenario()).queryIndexName;

export const runDynamoDBDataItemDriverQueryKeyConditionExpressionScenario =
  async () =>
    (await runDynamoDBDataItemDriverScenario()).queryKeyConditionExpression;

export const runDynamoDBDataItemDriverQueryScanIndexForwardAscScenario =
  async () =>
    (await runDynamoDBDataItemDriverScenario()).queryScanIndexForwardAsc;

export const runDynamoDBDataItemDriverQueryScanIndexForwardDescScenario =
  async () =>
    (await runDynamoDBDataItemDriverScenario()).queryScanIndexForwardDesc;

export const runDynamoDBDataItemDriverMissingReadErrorExpectedScenario =
  async () =>
    (await runDynamoDBDataItemDriverScenario()).missingReadErrorExpected;

export const runDynamoDBDataItemDriverInvalidCursorErrorExpectedScenario =
  async () =>
    (await runDynamoDBDataItemDriverScenario()).invalidCursorErrorExpected;

export const runDynamoDBDataItemDriverInCanonicalExpressionScenario =
  async () =>
    (await runDynamoDBDataItemDriverInOperatorScenario()).canonicalExpression;

export const runDynamoDBDataItemDriverInCanonicalValuesScenario = async () =>
  (await runDynamoDBDataItemDriverInOperatorScenario()).canonicalValues;

export const runDynamoDBDataItemDriverInCanonicalIdsScenario = async () =>
  (await runDynamoDBDataItemDriverInOperatorScenario()).canonicalIds;

export const runDynamoDBDataItemDriverInCombinedExpressionScenario = async () =>
  (await runDynamoDBDataItemDriverInOperatorScenario()).combinedExpression;

export const runDynamoDBDataItemDriverInCombinedIdsScenario = async () =>
  (await runDynamoDBDataItemDriverInOperatorScenario()).combinedIds;

export const runDynamoDBDataItemDriverInEmptyCandidatesErrorScenario =
  async () =>
    (await runDynamoDBDataItemDriverInOperatorScenario()).emptyCandidatesError;

export const runDynamoDBDataItemDriverInEmptyCandidatesCommandSentScenario =
  async () =>
    (await runDynamoDBDataItemDriverInOperatorScenario())
      .emptyCandidatesCommandSent;

export const runDynamoDBDataItemDriverInEmptyCandidatesErrorExpectedScenario =
  () => SEARCH_VALIDATION_ERRORS.INVALID_VALUE_OPTION;

/** Exercise physical batch sizing, missing records, retry caps and caller budgets. */
export const runDynamoDBCanonicalBatchScenario = async () => {
  const { QueryExecutionBudget, DEFAULT_INDEX_SEARCH_LIMITS } =
    await import("../../Indexing/query");
  const { driver } = buildDriver();
  const client = (driver as any).dynamoDBClient as {
    send: (command: any) => Promise<any>;
  };
  let calls = 0,
    callbacks = 0;
  const sizes: number[] = [];
  client.send = async (command) => {
    calls++;
    const keys = command.input.RequestItems.TestItems.Keys;
    sizes.push(keys.length);
    const retry = calls === 1 ? keys.slice(-1) : [];
    const responses = keys
      .slice(0, keys.length - retry.length)
      .filter((key: any) => unmarshall(key).id !== "item-219")
      .map((key: any) =>
        marshall({ id: unmarshall(key).id, name: "record", age: 1 }),
      );
    return {
      Responses: { TestItems: responses },
      UnprocessedKeys: retry.length ? { TestItems: { Keys: retry } } : {},
    };
  };
  const ids = Array.from({ length: 221 }, (_, index) => `item-${index}`);
  const result = await driver.readItems([...ids, "item-1"], {
    onRead: () => callbacks++,
  });
  const success = {
    count: result.size,
    calls,
    callbacks,
    sizes,
    missing: !result.has("item-219"),
  };
  calls = 0;
  client.send = async (command) => {
    calls++;
    return { UnprocessedKeys: command.input.RequestItems };
  };
  let exhausted = "none";
  try {
    await driver.readItems(["item-1"]);
  } catch (error: any) {
    exhausted = error.message;
  }
  const exhaustedCalls = calls;
  calls = 0;
  const budget = new QueryExecutionBudget({
    ...DEFAULT_INDEX_SEARCH_LIMITS,
    maxBackendPages: 2,
  });
  let bounded = "none";
  try {
    await driver.readItems(["item-1"], { onRead: () => budget.read() });
  } catch (error: any) {
    bounded = error.code;
  }
  return {
    ...success,
    exhausted,
    exhaustedCalls,
    bounded,
    boundedCalls: calls,
  };
};

/** Verify the SDK command binds every SET and ADD operand exactly once. */
export async function runDynamoDBUpdateExpressionScenario() {
  const driver = new DynamoDBDataItemDBDriver<Record<string, unknown>, "id">({
    tableName: "TestItems",
    uniquelyIdentifyingFieldName: "id",
  });
  let command: unknown;
  (driver as any).dynamoDBClient.send = async (input: unknown) => {
    command = input;
    return { Attributes: {} };
  };
  const { INCREMENT, DECREMENT } = TypeInfoORMUpdateOperators.NUMBER;
  await driver.updateItem(
    "original",
    {
      id: "replacement",
      omitted: undefined,
      score: 2,
      score_decrement: "literal",
      up: 3,
      upZero: 0,
      upNegative: -4,
      downZero: 0,
      downNegative: -5,
    },
    {
      fieldOperators: {
        score: DECREMENT,
        up: INCREMENT,
        upZero: INCREMENT,
        upNegative: INCREMENT,
        downZero: DECREMENT,
        downNegative: DECREMENT,
      },
    },
  );
  ok(command instanceof UpdateItemCommand);
  const {
    Key,
    UpdateExpression,
    ExpressionAttributeNames,
    ExpressionAttributeValues,
  } = command.input;
  deepStrictEqual(Key, { id: { S: "original" } });
  ok(UpdateExpression && ExpressionAttributeNames && ExpressionAttributeValues);
  const names = UpdateExpression.match(/#[a-zA-Z0-9_]+/g)!;
  const values = UpdateExpression.match(/:[a-zA-Z0-9_]+/g)!;
  deepStrictEqual(
    names.slice().sort(),
    Object.keys(ExpressionAttributeNames).sort(),
  );
  deepStrictEqual(
    values.slice().sort(),
    Object.keys(ExpressionAttributeValues).sort(),
  );
  const [set, add] = UpdateExpression.split(" ADD ");
  ok(set.startsWith("SET "));
  const bound = (pairs: string) =>
    Object.fromEntries(
      pairs.split(", ").map((pair) => {
        const [name, value] = pair.split(/ = | /);
        return [
          ExpressionAttributeNames[name],
          ExpressionAttributeValues[value],
        ];
      }),
    );
  deepStrictEqual(bound(set.slice(4)), { score_decrement: { S: "literal" } });
  deepStrictEqual(bound(add), {
    score: { N: "-2" },
    up: { N: "3" },
    upZero: { N: "0" },
    upNegative: { N: "-4" },
    downZero: { N: "0" },
    downNegative: { N: "5" },
  });
  strictEqual(command.input.ReturnValues, "ALL_NEW");
  return true;
}
