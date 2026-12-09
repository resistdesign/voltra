/** Native operations for exact test-owned canonical records; no scans or prefix deletion. */
import {
  GetItemCommand,
  PutItemCommand,
  DeleteItemCommand,
  type DynamoDBClient,
} from "@aws-sdk/client-dynamodb";
import { marshall, unmarshall } from "@aws-sdk/util-dynamodb";
import { buildRelationEdgeDdbKey } from "../../../src/api/ORM/drivers/DynamoDBDataItemDBDriver/Indexing/RelationalDdb";
import type { RelationalStorageRecord } from "../../../src/api/Indexing/rel/RelationalIndexBackend";
import { readIndexingTableFromEnv } from "../../common/IndexingTable";
import { DynamoDBDataItemDBDriver } from "../../../src/api/ORM/drivers/DynamoDBDataItemDBDriver";
import { ownershipEvidence, type Fixture } from "../fixtures";

export class MeasuredDemoDriver extends DynamoDBDataItemDBDriver<any, string> {
  constructor(tableName: string, primary: string, client: DynamoDBClient) {
    super({ tableName, uniquelyIdentifyingFieldName: primary });
    this.dynamoDBClient = client;
  }
}
export class FixtureStorage {
  constructor(private client: DynamoDBClient) {}
  private table(row: Fixture) {
    const table = process.env[`TABLE_${row.type.toUpperCase()}`];
    if (!table) throw new Error(`READINESS_MISSING_TABLE_${row.type}`);
    return table;
  }
  async read(row: Fixture) {
    const output = await this.client.send(
      new GetItemCommand({
        TableName: this.table(row),
        Key: marshall({ id: row.item.id }),
        ConsistentRead: true,
      }),
    );
    return output.Item ? unmarshall(output.Item) : undefined;
  }
  async seed(row: Fixture) {
    await this.client.send(
      new PutItemCommand({
        TableName: this.table(row),
        Item: marshall(row.item),
        ConditionExpression: "attribute_not_exists(#id)",
        ExpressionAttributeNames: { "#id": "id" },
      }),
    );
  }
  async removeDerivedRelationship(record: RelationalStorageRecord) {
    if (!["in", "out", "locator"].includes(record.direction))
      throw new Error("CANNOT_DELETE_AUTHORITY");
    await this.client.send(
      new DeleteItemCommand({
        TableName: readIndexingTableFromEnv(process.env).tableName,
        Key: marshall(
          buildRelationEdgeDdbKey(
            record.entityId,
            record.relation,
            record.direction,
            record.otherId,
          ),
        ),
        ConditionExpression: "#version = :version",
        ExpressionAttributeNames: { "#version": "version" },
        ExpressionAttributeValues: marshall({ ":version": record.version }),
      }),
    );
  }
  async assertOwned(row: Fixture) {
    const current = await this.read(row);
    const owner = ownershipEvidence(row);
    if (
      !current ||
      current[owner.field] !== owner.value ||
      current.id !== row.item.id
    )
      throw new Error(`FIXTURE_OWNERSHIP_CONFLICT:${row.type}:${row.item.id}`);
    return current;
  }
  /** Exact guarded deletion used only to introduce a reversible orphan fault. */
  async removeCanonical(row: Fixture) {
    await this.assertOwned(row);
    await this.client.send(
      new DeleteItemCommand({
        TableName: this.table(row),
        Key: marshall({ id: row.item.id }),
        ConditionExpression: "#run = :run",
        ExpressionAttributeNames: { "#run": "run" },
        ExpressionAttributeValues: marshall({ ":run": row.item.run }),
      }),
    );
  }
}

export type NativeWork = {
  requests: number;
  attempts: number;
  reads: number;
  writes: number;
  scans: number;
  rows: number;
  elapsedMs: number;
};
/** Request/attempt and returned/evaluated row proxies, not a billing-cost estimator. */
export async function measureNative<T>(
  client: DynamoDBClient,
  limit: number,
  run: (work: NativeWork) => Promise<T>,
): Promise<{ value: T; work: NativeWork }> {
  const start = Date.now();
  const work: NativeWork = {
    requests: 0,
    attempts: 0,
    reads: 0,
    writes: 0,
    scans: 0,
    rows: 0,
    elapsedMs: 0,
  };
  client.middlewareStack.add(
    (next: any, context: any) => async (args: any) => {
      if (++work.requests > limit) throw new Error("NATIVE_REQUEST_BUDGET");
      const read = /^(Get|BatchGet|Query|Scan)/.test(context.commandName);
      if (read) work.reads++;
      else work.writes++;
      if (context.commandName === "ScanCommand") work.scans++;
      const result = await next(args);
      work.attempts += result.output?.$metadata?.attempts ?? 1;
      work.rows +=
        result.output?.ScannedCount ??
        result.output?.Count ??
        (result.output?.Item ? 1 : 0);
      return result;
    },
    { step: "initialize", name: "voltraLiveMeasurement" },
  );
  try {
    return { value: await run(work), work };
  } catch (error) {
    // Preserve measured work on failed support operations without dumping SDK inputs/credentials.
    return {
      value: {
        supportError:
          error instanceof Error
            ? error.name + ":" + error.message.slice(0, 160)
            : "SUPPORT_FAILURE",
      } as T,
      work,
    };
  } finally {
    work.elapsedMs = Date.now() - start;
    client.middlewareStack.remove("voltraLiveMeasurement");
  }
}
