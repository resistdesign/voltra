import { ListObjectsV2Command } from "@aws-sdk/client-s3";
import { BatchGetItemCommand, ScanCommand } from "@aws-sdk/client-dynamodb";
import { marshall, unmarshall } from "@aws-sdk/util-dynamodb";
import { ItemRelationshipInfoIdentifyingKeys } from "../../../../common/ItemRelationshipInfoTypes";
import type { TypeInfoMap } from "../../../../common/TypeParsing/TypeInfo";
import { TypeInfoORMService } from "../../TypeInfoORMService";
import { DynamoDBDataItemDBDriver } from "../DynamoDBDataItemDBDriver";
import { InMemoryDataItemDBDriver } from "../InMemoryDataItemDBDriver";
import { InMemoryFileItemDBDriver } from "../InMemoryFileItemDBDriver";
import { InMemoryItemRelationshipDBDriver } from "../InMemoryItemRelationshipDBDriver";
import { S3FileItemDBDriver } from "../S3FileItemDBDriver";

/** Actual driver adapters: unordered canonical scans require bounded exact identity order. */
export const runCanonicalDriverSeekParity = async () => {
  let rows = Array.from({ length: 40 }, (_, index) => ({
    id: `f${String(index).padStart(2, "0")}`,
    name: `f${String(index).padStart(2, "0")}`,
  }));
  let physical = [
    ...rows.filter((_, index) => index % 2),
    ...rows.filter((_, index) => index % 2 === 0),
  ].reverse();
  const map: TypeInfoMap = {
    Record: {
      primaryField: "id",
      tags: { fullPaging: true },
      fields: {
        id: { type: "string", array: false, readonly: false, optional: false },
        name: {
          type: "string",
          array: false,
          readonly: false,
          optional: false,
        },
      },
    },
  };
  const rel = new InMemoryItemRelationshipDBDriver({
    tableName: "rel",
    uniquelyIdentifyingFieldName: ItemRelationshipInfoIdentifyingKeys.id,
  });
  const memory = new InMemoryDataItemDBDriver({
    tableName: "items",
    uniquelyIdentifyingFieldName: "id",
    generateUniqueIdentifier: (item: any) => item.id,
  });
  const files = new InMemoryFileItemDBDriver({
    tableName: "items",
    uniquelyIdentifyingFieldName: "id",
  });
  for (const row of physical) {
    await memory.createItem(row);
    await files.createItem(row);
  }
  const dynamo = () => {
    const driver = new DynamoDBDataItemDBDriver({
      tableName: "items",
      uniquelyIdentifyingFieldName: "id",
    });
    (driver as any).dynamoDBClient.send = async (command: any) => {
      if (command instanceof ScanCommand) {
        const previous = command.input.ExclusiveStartKey
          ? unmarshall(command.input.ExclusiveStartKey).id
          : undefined;
        const start =
          previous === undefined
            ? 0
            : physical.findIndex((row) => row.id === previous) + 1;
        const page = physical.slice(
          start,
          start + (command.input.Limit ?? 100),
        );
        return {
          Items: page.map((row) => marshall(row)),
          LastEvaluatedKey:
            start + page.length < physical.length
              ? marshall({ id: page.at(-1)!.id })
              : undefined,
        };
      }
      if (command instanceof BatchGetItemCommand)
        return {
          Responses: {
            items: command.input.RequestItems!.items.Keys!.flatMap((key) => {
              const row = rows.find((row) => row.id === unmarshall(key).id);
              return row ? [marshall(row)] : [];
            }),
          },
        };
      throw new Error("Unexpected canonical physical operation");
    };
    return driver;
  };
  let s3ListRequests = 0;
  const s3 = () => {
    const driver = new S3FileItemDBDriver({
      tableName: "items",
      uniquelyIdentifyingFieldName: "id",
      dbSpecificConfig: { bucketName: "files" },
    });
    const send = async (command: any) => {
      if (command instanceof ListObjectsV2Command) {
        s3ListRequests++;
        const previous = command.input.ContinuationToken;
        const start = previous
          ? physical.findIndex((row) => `scan:${row.id}` === previous) + 1
          : 0;
        const limit = command.input.MaxKeys ?? 1000;
        if (limit < 1)
          throw new Error(
            "Unbounded/replayed S3 page exceeded its requested maximum",
          );
        const page = physical.slice(start, start + limit);
        return {
          Contents: page.map((row) => ({ Key: `items/${row.id}` })),
          NextContinuationToken:
            start + page.length < physical.length
              ? `scan:${page.at(-1)!.id}`
              : undefined,
        };
      }
      return { ContentLength: 0, Metadata: {} };
    };
    (driver as any).s3FileDriver.s3.send = send;
    (driver as any).s3.send = send;
    return driver;
  };
  const exercise = async (factory: () => any) => {
    const ids: unknown[] = [];
    let cursor: string | undefined;
    let positionsOnly = true;
    let pages = 0;
    do {
      const service = new TypeInfoORMService({
        typeInfoMap: map,
        useDAC: false,
        getDriver: factory,
        getRelationshipDriver: () => rel,
      });
      const page = await service.list("Record", { itemsPerPage: 2, cursor }, [
        "id",
      ]);
      ids.push(...page.items.map((item) => item.id));
      cursor = page.cursor;
      if (cursor) {
        const token = JSON.parse(cursor);
        positionsOnly &&=
          Object.keys(token).sort().join() === "after,query,version" &&
          token.after.id === page.items.at(-1)!.id &&
          JSON.stringify(token.after.order) === "[]";
      }
      if (++pages > 30)
        throw new Error("Canonical traversal failed termination");
    } while (cursor);
    return {
      exact: JSON.stringify(ids) === JSON.stringify(rows.map((row) => row.id)),
      total: ids.length,
      positionsOnly,
      terminal: !cursor,
    };
  };
  const bounded = async (factory: () => any) => {
    try {
      await exercise(factory);
      return "none";
    } catch (error: any) {
      return error.code;
    }
  };
  const results = {
    memory: await exercise(() => memory),
    files: await exercise(() => files),
    dynamo: await exercise(dynamo),
    s3: await exercise(s3),
  };
  rows = Array.from({ length: 520 }, (_, index) => ({
    id: `large${index}`,
    name: `large${index}`,
  }));
  physical = [...rows].reverse();
  const driver = s3();
  const initialReads = s3ListRequests;
  const physicalPage = await driver.listItems({ itemsPerPage: 2 });
  const boundedS3Page =
    physicalPage.items.length === 2 &&
    !!physicalPage.cursor &&
    s3ListRequests === initialReads + 1;
  let emptyReads = 0;
  (driver as any).s3FileDriver.s3.send = async () => ({
    Contents: [],
    NextContinuationToken: `empty${++emptyReads}`,
  });
  let emptyPageBudget = "none";
  try {
    await driver.listItems({ itemsPerPage: 1 });
  } catch (error: any) {
    emptyPageBudget = error.message;
  }
  return {
    ...results,
    dynamoBound: await bounded(dynamo),
    s3Bound: await bounded(s3),
    boundedS3Page,
    emptyPageBudget,
  };
};
