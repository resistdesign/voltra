import {
  tokenize,
  tokenizeLossyTrigrams,
} from "../../../src/api/Indexing/tokenize";
import {
  encodeTokenKey,
  encodeTokenDocSortKey,
  encodeDocKey,
  encodeDocTokenSortKey,
} from "../../../src/api/ORM/drivers/DynamoDBDataItemDBDriver/Indexing/FullTextSchema";
import type { TypeInfoORMServiceConfig } from "../../../src/api/ORM/TypeInfoORMService";
import {
  buildStructuredTermItem,
  buildStructuredRangeItem,
} from "../../../src/api/Indexing/structured/StructuredIndexRecords";
import { buildStructuredStringContainsTokens } from "../../../src/api/Indexing/structured/StructuredStringLike";
import { typeIdentityField } from "../../../src/api/Indexing/typeIdentity";
import { qualifyIndexField } from "../../../src/api/Indexing/fieldQualification";
import { normalizeDocId } from "../../../src/api/Indexing/docId";
/** Native operations for exact test-owned canonical records; no scans or prefix deletion. */
import {
  GetItemCommand,
  BatchGetItemCommand,
  PutItemCommand,
  DeleteItemCommand,
  type DynamoDBClient,
} from "@aws-sdk/client-dynamodb";
import { marshall, unmarshall } from "@aws-sdk/util-dynamodb";
import { buildRelationEdgeDdbKey } from "../../../src/api/ORM/drivers/DynamoDBDataItemDBDriver/Indexing/RelationalDdb";
import type { RelationalStorageRecord } from "../../../src/api/Indexing/rel/RelationalIndexBackend";
import { readIndexingTableFromEnv } from "../../common/IndexingTable";
import { DynamoDBDataItemDBDriver } from "../../../src/api/ORM/drivers/DynamoDBDataItemDBDriver";
import {
  ownershipEvidence,
  mutationSnapshots,
  type Fixture,
} from "../fixtures";

/**
 * VOLTRA TESTING ONE-OFF ONLY — NOT RECOMMENDED DRIVER USAGE.
 *
 * This demo-specific subclass exists solely to share the SDK client measured by
 * Voltra's own confirmation tests. It is not an application example or a
 * recommended way to use or extend a Driver. Applications should instantiate the
 * standard DynamoDBDataItemDBDriver with its supported configuration. Do not copy
 * this protected-client replacement pattern.
 */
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
  private reservation(row: Fixture, run: string, position: number) {
    return { type: "Health", item: { id: `${run}/mutation/${position}` } };
  }
  private healthTable() {
    const name = process.env.HEALTH_TABLE;
    if (!name) throw new Error("READINESS_MISSING_HEALTH_TABLE");
    return name;
  }
  /** Durable intent follows a strong absence check, before any possibly ambiguous write. */
  async reserve(row: Fixture, run: string, revision: string, position: number) {
    if (await this.read(row))
      throw new Error(
        `FIXTURE_RESERVATION_CONFLICT:${row.type}:${row.item.id}`,
      );
    await this.client.send(
      new PutItemCommand({
        TableName: this.healthTable(),
        Item: marshall({
          ...this.reservation(row, run, position).item,
          run,
          revision,
          type: row.type,
          key: row.item.id,
          owner: ownershipEvidence(row),
        }),
        ConditionExpression: "attribute_not_exists(#id)",
        ExpressionAttributeNames: { "#id": "id" },
      }),
    );
  }
  async reserved(
    row: Fixture,
    run: string,
    revision: string,
    position: number,
  ) {
    const response = await this.client.send(
      new GetItemCommand({
        TableName: this.healthTable(),
        Key: marshall(this.reservation(row, run, position).item),
        ConsistentRead: true,
      }),
    );
    if (!response.Item) return false;
    const value = unmarshall(response.Item),
      owner = ownershipEvidence(row);
    if (
      value.run !== run ||
      value.revision !== revision ||
      value.type !== row.type ||
      value.key !== row.item.id ||
      value.owner?.field !== owner.field ||
      value.owner?.value !== owner.value
    )
      throw new Error("INCOMPATIBLE_MUTATION_RESERVATION");
    return true;
  }
  async release(row: Fixture, run: string, revision: string, position: number) {
    await this.client.send(
      new DeleteItemCommand({
        TableName: this.healthTable(),
        Key: marshall(this.reservation(row, run, position).item),
        ConditionExpression: "#run = :run AND #revision = :revision",
        ExpressionAttributeNames: { "#run": "run", "#revision": "revision" },
        ExpressionAttributeValues: marshall({
          ":run": run,
          ":revision": revision,
        }),
      }),
    );
  }
  /** Refuse a replaced canonical snapshot; cross-store cleanup still assumes exclusive fixture ownership. */
  async deleteSnapshot(row: Fixture, current?: Record<string, any>) {
    const names: Record<string, string> = { "#id": "id" },
      values: Record<string, any> = {};
    const conditions = current
      ? Object.entries(current).map(([key, value], n) => {
          names[`#f${n}`] = key;
          values[`:v${n}`] = value;
          return `#f${n} = :v${n}`;
        })
      : ["attribute_not_exists(#id)"];
    await this.client.send(
      new DeleteItemCommand({
        TableName: this.table(row),
        Key: marshall({ id: row.item.id }),
        ConditionExpression: conditions.join(" AND "),
        ExpressionAttributeNames: current
          ? Object.fromEntries(
              Object.entries(names).filter(([k]) => k !== "#id"),
            )
          : names,
        ...(current ? { ExpressionAttributeValues: marshall(values) } : {}),
      }),
    );
    return true;
  }
  /** Reconcile only deterministic document postings, including a delete interrupted after metadata CAS.
   * Never delete shared occupancy cells, canonical data or document/authority version evidence.
   */
  async reconcilePostings(
    row: Fixture,
    run: string,
    config: TypeInfoORMServiceConfig,
    current?: Record<string, any>,
  ) {
    if (await this.read(row))
      throw new Error("CANONICAL_REAPPEARED_DURING_CLEANUP");
    const table = readIndexingTableFromEnv(process.env).tableName,
      doc = normalizeDocId(row.item.id, "id");
    const keys = new Map<string, { pk: string; sk: string }>();
    const add = (item: { pk: string; sk: string }) =>
      keys.set(JSON.stringify([item.pk, item.sk]), {
        pk: item.pk,
        sk: item.sk,
      });
    add(buildStructuredTermItem(typeIdentityField(row.type), true, "eq", doc));
    const snapshots = [
      ...mutationSnapshots(row, run),
      ...(current ? [current] : []),
    ];
    for (const item of snapshots)
      for (const [name, capability] of Object.entries(
        config.indexing!.fieldsByType?.[row.type] ?? {},
      )) {
        const value = item[name];
        if (capability.text && typeof value === "string") {
          const field = qualifyIndexField(row.type, capability.field ?? name);
          for (const token of new Set(tokenizeLossyTrigrams(value).tokens)) {
            add({
              pk: encodeTokenKey(field, token),
              sk: encodeTokenDocSortKey(doc),
            });
            add({
              pk: encodeDocKey(doc),
              sk: encodeDocTokenSortKey(field, token),
            });
          }
          for (const token of new Set(tokenize(value).tokens)) {
            add({
              pk: encodeTokenKey(field, token, "exact"),
              sk: encodeTokenDocSortKey(doc),
            });
            add({
              pk: encodeDocKey(doc),
              sk: encodeDocTokenSortKey(field, token),
            });
            add({
              pk: encodeDocKey(doc, "positions"),
              sk: encodeDocTokenSortKey(field, token),
            });
          }
        }
        if (!capability.exact && !capability.membership && !capability.range)
          continue;
        if (value === undefined) continue;
        const fields = [qualifyIndexField(row.type, capability.field ?? name)];
        if (row.type === "CommunityPost" && name === "catalogCode")
          fields.push(qualifyIndexField(row.type, "catalog_code"));
        if (row.type === "CommunityCatalog" && name === "code")
          fields.push(qualifyIndexField(row.type, "sku"));
        for (const field of fields) {
          if (Array.isArray(value)) {
            for (const entry of value)
              if (
                entry === null ||
                ["string", "number", "boolean"].includes(typeof entry)
              )
                add(buildStructuredTermItem(field, entry, "contains", doc));
          } else if (
            value === null ||
            ["string", "number", "boolean"].includes(typeof value)
          ) {
            add(buildStructuredTermItem(field, value, "eq", doc));
            add(buildStructuredRangeItem(field, value, doc));
            if (typeof value === "string")
              for (const token of buildStructuredStringContainsTokens(
                value,
                config.indexing!.tokenizer,
              ))
                add(buildStructuredTermItem(field, token, "contains", doc));
          }
        }
      }
    if (keys.size > 2000) throw new Error("EXACT_POSTING_CHECK_BUDGET");
    const all = [...keys.values()];
    for (let start = 0; start < all.length; start += 100) {
      const response = await this.client.send(
        new BatchGetItemCommand({
          RequestItems: {
            [table]: {
              Keys: all.slice(start, start + 100).map((key) => marshall(key)),
              ConsistentRead: true,
            },
          },
        }),
      );
      if (Object.keys(response.UnprocessedKeys ?? {}).length)
        throw new Error("UNPROCESSED_EXACT_POSTING_CHECK");
      for (const encoded of response.Responses?.[table] ?? []) {
        const posting = unmarshall(encoded);
        if (posting.docId !== undefined && posting.docId !== doc)
          throw new Error("AMBIGUOUS_EXACT_POSTING");
        // Conditional identity check prevents deleting a concurrently replaced unrelated record.
        if (await this.read(row))
          throw new Error("CANONICAL_REAPPEARED_DURING_CLEANUP");
        const names: Record<string, string> = {},
          values: Record<string, any> = {};
        const condition = Object.entries(posting).map(([name, value], n) => {
          names[`#p${n}`] = name;
          values[`:p${n}`] = value;
          return `#p${n} = :p${n}`;
        });
        await this.client.send(
          new DeleteItemCommand({
            TableName: table,
            Key: marshall({ pk: posting.pk, sk: posting.sk }),
            ConditionExpression: condition.join(" AND "),
            ExpressionAttributeNames: names,
            ExpressionAttributeValues: marshall(values),
          }),
        );
        const check = await this.client.send(
          new GetItemCommand({
            TableName: table,
            Key: marshall({ pk: posting.pk, sk: posting.sk }),
            ConsistentRead: true,
          }),
        );
        if (check.Item) throw new Error("EXACT_POSTING_CLEANUP_RESIDUAL");
      }
    }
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
  failedRequests: number;
  unknownAttempts: number;
  capacityResponses: number;
  capacityUnavailable: number;
  readCapacity: number;
  writeCapacity: number;
};
/** Initialize independent per-action measurement counters. */
export const emptyNativeWork = (): NativeWork => ({
  requests: 0,
  attempts: 0,
  reads: 0,
  writes: 0,
  scans: 0,
  rows: 0,
  elapsedMs: 0,
  failedRequests: 0,
  unknownAttempts: 0,
  capacityResponses: 0,
  capacityUnavailable: 0,
  readCapacity: 0,
  writeCapacity: 0,
});
/** Sum top-level table totals once; Table/LSI/GSI details are already included in those totals. */
export function capacityTotals(capacity: any) {
  return (
    Array.isArray(capacity) ? capacity : capacity ? [capacity] : []
  ).reduce(
    (sum, c) => ({
      read: sum.read + (c.ReadCapacityUnits ?? 0),
      write: sum.write + (c.WriteCapacityUnits ?? 0),
    }),
    { read: 0, write: 0 },
  );
}
/** Diagnostic-only capacity requests. Unsupported operations and failures remain visibly unmeasured. */
export async function measureNative<T>(
  client: DynamoDBClient,
  limit: number,
  run: (work: NativeWork) => Promise<T>,
): Promise<{
  value: T;
  work: NativeWork;
  capacityMissingByCommand: Record<string, number>;
}> {
  const start = Date.now(),
    work = emptyNativeWork();
  const capacityMissingByCommand: Record<string, number> = {};
  const missingCapacity = (command: string) => {
    work.capacityUnavailable++;
    capacityMissingByCommand[command] =
      (capacityMissingByCommand[command] ?? 0) + 1;
  };
  const capacityCommands =
    /^(GetItem|PutItem|DeleteItem|UpdateItem|Query|Scan|BatchGetItem|BatchWriteItem|TransactGetItems|TransactWriteItems)Command$/;
  client.middlewareStack.add(
    (next: any, context: any) => async (args: any) => {
      if (work.requests >= limit) throw new Error("NATIVE_REQUEST_BUDGET");
      if (Date.now() - start > 24000)
        throw new Error("NATIVE_INVOCATION_TIME_BUDGET");
      work.requests++;
      const read = /^(Get|BatchGet|TransactGet|Query|Scan)/.test(
        context.commandName,
      );
      if (read) work.reads++;
      else work.writes++;
      if (context.commandName === "ScanCommand") work.scans++;
      if (capacityCommands.test(context.commandName))
        args.input.ReturnConsumedCapacity = "TOTAL";
      try {
        const result = await next(args),
          output = result.output;
        work.attempts += output?.$metadata?.attempts ?? 1;
        work.rows +=
          output?.ScannedCount ?? output?.Count ?? (output?.Item ? 1 : 0);
        if (output?.ConsumedCapacity) {
          work.capacityResponses++;
          const units = capacityTotals(output.ConsumedCapacity);
          // Some APIs return only CapacityUnits. The operation determines their read/write kind.
          const capacities = Array.isArray(output.ConsumedCapacity)
            ? output.ConsumedCapacity
            : [output.ConsumedCapacity];
          for (const c of capacities)
            if (
              c.ReadCapacityUnits === undefined &&
              c.WriteCapacityUnits === undefined
            )
              if (read) units.read += c.CapacityUnits ?? 0;
              else units.write += c.CapacityUnits ?? 0;
          work.readCapacity += units.read;
          work.writeCapacity += units.write;
        } else missingCapacity(context.commandName);
        return result;
      } catch (error: any) {
        work.failedRequests++;
        missingCapacity(context.commandName);
        if (error?.$metadata?.attempts !== undefined)
          work.attempts += error.$metadata.attempts;
        else work.unknownAttempts++;
        throw error;
      }
    },
    { step: "initialize", name: "voltraLiveMeasurement" },
  );
  try {
    return { value: await run(work), work, capacityMissingByCommand };
  } catch (error) {
    return {
      value: {
        supportError:
          error instanceof Error
            ? error.name + ":" + error.message.slice(0, 160)
            : "SUPPORT_FAILURE",
      } as T,
      work,
      capacityMissingByCommand,
    };
  } finally {
    work.elapsedMs = Date.now() - start;
    client.middlewareStack.remove("voltraLiveMeasurement");
  }
}
