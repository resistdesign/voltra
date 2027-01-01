import { isDeepStrictEqual } from "node:util";
/** Offline SDK seam for rehearsing private support; never bundled by the API entrypoint. */
import {
  ConditionalCheckFailedException,
  type DynamoDBClient,
} from "@aws-sdk/client-dynamodb";
import { marshall, unmarshall } from "@aws-sdk/util-dynamodb";
import { InMemoryDynamoQueryClient } from "../../../src/api/ORM/drivers/DynamoDBDataItemDBDriver/Indexing/InMemoryDynamoQueryClient.test-utils";

export function installLocalSdkDouble(client: DynamoDBClient) {
  const indexes = new InMemoryDynamoQueryClient();
  const canonical = new Map<string, Map<string, any>>();
  let calls = 0;
  client.config.region = async () => "us-east-1";
  const table = (name: string) => {
    if (!canonical.has(name)) canonical.set(name, new Map());
    return canonical.get(name)!;
  };
  const conditionFailed = () => {
    throw new ConditionalCheckFailedException({
      message: "ConditionalCheckFailedException",
      $metadata: {},
    });
  };
  const execute = async (
    command: string,
    aws: any,
    topLevel = true,
  ): Promise<any> => {
    if (topLevel) calls++;
    if (calls > 60000) throw new Error("LOCAL_SDK_DOUBLE_BUDGET");
    const decode = (v: any) => (v ? unmarshall(v) : undefined);
    const input = {
      ...aws,
      ...(aws.Key ? { Key: decode(aws.Key) } : {}),
      ...(aws.Item ? { Item: decode(aws.Item) } : {}),
      ...(aws.ExpressionAttributeValues
        ? { ExpressionAttributeValues: decode(aws.ExpressionAttributeValues) }
        : {}),
      ...(aws.ExclusiveStartKey
        ? { ExclusiveStartKey: decode(aws.ExclusiveStartKey) }
        : {}),
    };
    if (command === "BatchWriteItemCommand") {
      const request: any = {};
      for (const [name, writes] of Object.entries(aws.RequestItems) as any)
        request[name] = writes.map((w: any) =>
          w.PutRequest
            ? { PutRequest: { Item: decode(w.PutRequest.Item) } }
            : { DeleteRequest: { Key: decode(w.DeleteRequest.Key) } },
        );
      return indexes.batchWriteItem({ RequestItems: request });
    }
    if (command === "BatchGetItemCommand") {
      const responses: any = {};
      for (const [name, request] of Object.entries(aws.RequestItems) as any) {
        responses[name] = [];
        for (const key of request.Keys) {
          const row = await execute(
            "GetItemCommand",
            {
              TableName: name,
              Key: key,
              ConsistentRead: true,
            },
            false,
          );
          if (row.Item) responses[name].push(row.Item);
        }
      }
      return { Responses: responses };
    }
    const indexed =
      input.Key?.pk !== undefined ||
      input.Item?.pk !== undefined ||
      command === "QueryCommand";
    if (indexed) {
      if (command === "GetItemCommand") {
        const r = await indexes.getItem(input);
        return {
          Item: r.Item
            ? marshall(r.Item, { removeUndefinedValues: true })
            : undefined,
        };
      }
      if (command === "PutItemCommand") {
        const r = await indexes.putItem(input);
        if (r.conditionFailed) conditionFailed();
        return {};
      }
      if (command === "DeleteItemCommand") {
        const current = (await indexes.getItem(input)).Item;
        if (input.ConditionExpression)
          for (const clause of input.ConditionExpression.split(" AND ")) {
            const [name, value] = clause.split(" = ");
            if (
              !isDeepStrictEqual(
                current?.[input.ExpressionAttributeNames[name]],
                input.ExpressionAttributeValues[value],
              )
            )
              conditionFailed();
          }
        await indexes.batchWriteItem({
          RequestItems: {
            [input.TableName]: [{ DeleteRequest: { Key: input.Key } }],
          },
        });
        return {};
      }
      if (command === "QueryCommand") {
        const r = await indexes.query(input);
        return {
          Items: r.Items?.map((i) =>
            marshall(i, { removeUndefinedValues: true }),
          ),
          LastEvaluatedKey: r.LastEvaluatedKey
            ? marshall(r.LastEvaluatedKey)
            : undefined,
          ScannedCount: r.Items?.length ?? 0,
        };
      }
      throw new Error(`UNSUPPORTED_LOCAL_INDEX_COMMAND:${command}`);
    }
    const rows = table(input.TableName),
      id = JSON.stringify(input.Key?.id ?? input.Item?.id);
    const current = rows.get(id);
    const project = (row: Record<string, unknown>) =>
      input.ProjectionExpression
        ? Object.fromEntries(
            input.ProjectionExpression.split(", ")
              .map((p: string) => input.ExpressionAttributeNames[p])
              .filter((p: string) => p in row)
              .map((p: string) => [p, row[p]]),
          )
        : row;
    // Readiness only requests the first, bounded canonical page.
    if (
      command === "ScanCommand" &&
      !input.ExclusiveStartKey &&
      !input.FilterExpression &&
      input.Limit > 0
    ) {
      const page = [...rows.values()].slice(0, input.Limit);
      return {
        Items: page.map((row) =>
          marshall(project(row), { removeUndefinedValues: true }),
        ),
        LastEvaluatedKey:
          page.length < rows.size ? marshall({ id: page.at(-1).id }) : undefined,
      };
    }
    if (command === "GetItemCommand") {
      return {
        Item: current
          ? marshall(project(current), { removeUndefinedValues: true })
          : undefined,
      };
    }
    if (command === "PutItemCommand") {
      if (input.ConditionExpression) {
        if (input.ConditionExpression.startsWith("attribute_not_exists")) {
          if (current) conditionFailed();
        } else
          for (const clause of input.ConditionExpression.split(" AND ")) {
            const [name, value] = clause.split(" = ");
            if (
              !isDeepStrictEqual(
                current?.[input.ExpressionAttributeNames[name]],
                input.ExpressionAttributeValues[value],
              )
            )
              conditionFailed();
          }
      }
      rows.set(id, structuredClone(input.Item));
      return {};
    }
    if (command === "DeleteItemCommand") {
      if (input.ConditionExpression) {
        const condition = input.ConditionExpression;
        if (condition.startsWith("attribute_not_exists")) {
          if (current) conditionFailed();
        } else
          for (const clause of condition.split(" AND ")) {
            const [name, value] = clause.split(" = ");
            if (
              !isDeepStrictEqual(
                current?.[input.ExpressionAttributeNames[name]],
                input.ExpressionAttributeValues[value],
              )
            )
              conditionFailed();
          }
      }
      rows.delete(id);
      return {};
    }
    if (command === "UpdateItemCommand") {
      for (const [label, pattern, bindings] of [
        ["name", /#[a-zA-Z0-9_]+/g, input.ExpressionAttributeNames],
        ["value", /:[a-zA-Z0-9_]+/g, input.ExpressionAttributeValues],
      ] as const) {
        const references = new Set(input.UpdateExpression.match(pattern));
        for (const key of Object.keys(bindings ?? {}))
          if (!references.has(key))
            throw new Error(`Unused update ${label}: ${key}`);
        for (const key of references)
          if (!Object.hasOwn(bindings ?? {}, String(key)))
            throw new Error(`Missing update ${label}: ${key}`);
      }
      const row = { ...current, ...input.Key };
      const set = input.UpdateExpression.match(/^SET (.*?)(?: ADD |$)/)?.[1];
      if (set)
        for (const pair of set.split(", ")) {
          const [key, value] = pair.split(" = ");
          row[input.ExpressionAttributeNames[key]] =
            input.ExpressionAttributeValues[value];
        }
      const add = input.UpdateExpression.match(/(?:^| )ADD (.*)$/)?.[1];
      if (add)
        for (const pair of add.split(", ")) {
          const [key, value] = pair.split(" ");
          const name = input.ExpressionAttributeNames[key];
          row[name] = (row[name] ?? 0) + input.ExpressionAttributeValues[value];
        }
      rows.set(id, row);
      return { Attributes: marshall(row, { removeUndefinedValues: true }) };
    }
    throw new Error(`UNSUPPORTED_LOCAL_CANONICAL_COMMAND:${command}`);
  };
  client.middlewareStack.add(
    (_next: any, context: any) => async (args: any) => ({
      response: {},
      output: {
        ...(await execute(context.commandName, args.input)),
        $metadata: { attempts: 1 },
      },
    }),
    { step: "serialize", priority: "high", name: "offlineVoltraSupport" },
  );
  return {
    calls: () => calls,
    rows: canonical,
    indexes,
    remove: () => client.middlewareStack.remove("offlineVoltraSupport"),
  };
}
