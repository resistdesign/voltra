import {
  GetItemCommand,
  PutItemCommand,
  DeleteItemCommand,
} from "@aws-sdk/client-dynamodb";
import { marshall, unmarshall } from "@aws-sdk/util-dynamodb";
import { DATA_ITEM_DB_DRIVER_ERRORS } from "../../../src/api/ORM/drivers/common";
/** Real shared Health storage, namespaced exact keys with a durable bounded recovery manifest. */
import { DriverHealthStore } from "../../../src/health/DriverHealthStore";
import type {
  HealthStore,
  HealthRecordCreateInput,
  HealthRecordPutInput,
  HealthRecordUpdateInput,
  HealthRecordListOptions,
} from "../../../src/health/Types";
import { MeasuredDemoDriver } from "./fixtureStorage";
import { ddbClient } from "../../api/ddbClient";
import { readHealthTableNameFromEnv } from "../../common/HealthTable";

export class ScopedHealthStore implements HealthStore {
  private readonly backend: DriverHealthStore;
  private readonly prefix: string;
  private readonly manifestId: string;
  private keys: string[] = [];
  private sequence = 0;
  constructor(run: string) {
    const table = readHealthTableNameFromEnv(process.env);
    const driver = new MeasuredDemoDriver(table, "id", ddbClient);
    const read = async (id: string) => {
      const output = await ddbClient.send(
        new GetItemCommand({
          TableName: table,
          Key: marshall({ id }),
          ConsistentRead: true,
        }),
      );
      const row = output.Item ? unmarshall(output.Item) : undefined;
      if (row && row.voltraFixtureRun !== run)
        throw new Error(`FOREIGN_HEALTH_RECORD:${id}`);
      return row;
    };
    driver.readItem = async (id: string) => {
      const row = await read(id);
      if (!row) throw new Error(DATA_ITEM_DB_DRIVER_ERRORS.ITEM_NOT_FOUND);
      return row;
    };
    const guard = (
      current?: Record<string, any>,
    ): Pick<
      import("@aws-sdk/client-dynamodb").PutItemCommandInput,
      | "ConditionExpression"
      | "ExpressionAttributeNames"
      | "ExpressionAttributeValues"
    > =>
      current
        ? {
            ConditionExpression: "#owner = :owner AND #updated = :updated",
            ExpressionAttributeNames: {
              "#owner": "voltraFixtureRun",
              "#updated": "updatedAt",
            },
            ExpressionAttributeValues: marshall({
              ":owner": run,
              ":updated": current.updatedAt,
            }),
          }
        : {
            ConditionExpression: "attribute_not_exists(#id)",
            ExpressionAttributeNames: { "#id": "id" },
          };
    driver.updateItem = async (id: string, changes: any) => {
      const current = await read(id);
      await ddbClient.send(
        new PutItemCommand({
          TableName: table,
          Item: marshall(
            { ...current, ...changes, id, voltraFixtureRun: run },
            { removeUndefinedValues: true },
          ),
          ...guard(current),
        }),
      );
      return true;
    };
    driver.deleteItem = async (id: string) => {
      const current = await read(id);
      if (!current) return false;
      await ddbClient.send(
        new DeleteItemCommand({
          TableName: table,
          Key: marshall({ id }),
          ...guard(current),
        }),
      );
      if (await read(id)) throw new Error(`HEALTH_CLEANUP_RESIDUAL:${id}`);
      return true;
    };
    this.backend = new DriverHealthStore(driver);
    this.prefix = `${run}/health/`;
    this.manifestId = `${run}/health-manifest`;
  }
  private key(id: string) {
    return this.prefix + encodeURIComponent(id);
  }
  async load() {
    const manifest = await this.backend.readRecord(this.manifestId);
    const keys = manifest?.data?.keys ?? [];
    if (
      !Array.isArray(keys) ||
      keys.length > 64 ||
      keys.some((k) => typeof k !== "string" || !k.startsWith(this.prefix))
    )
      throw new Error("INVALID_HEALTH_RECOVERY_MANIFEST");
    this.keys = keys;
    return this;
  }
  private async remember(id: string) {
    const key = this.key(id);
    if (!this.keys.includes(key)) {
      if (this.keys.length >= 64) throw new Error("HEALTH_RECORD_BUDGET");
      this.keys.push(key);
      await this.backend.putRecord(this.manifestId, {
        kind: "custom",
        scope: this.prefix,
        data: { keys: this.keys },
        expiresAt: Date.now() + 86400000,
      });
    }
    return key;
  }
  async createRecord(record: HealthRecordCreateInput) {
    const id = `created-${this.sequence++}`;
    await this.putRecord(id, record);
    return id;
  }
  async putRecord(id: string, record: HealthRecordPutInput) {
    return this.backend.putRecord(await this.remember(id), record);
  }
  async readRecord(id: string) {
    const row = await this.backend.readRecord(this.key(id));
    return row ? { ...row, id } : undefined;
  }
  async updateRecord(id: string, changes: HealthRecordUpdateInput) {
    return this.backend.updateRecord(await this.remember(id), changes);
  }
  async deleteRecord(id: string) {
    return this.backend.deleteRecord(this.key(id));
  }
  async listRecords(options: HealthRecordListOptions = {}) {
    const keys = [...this.keys]
      .sort()
      .filter((k) => !options.cursor || k > options.cursor);
    const selected = keys.slice(0, Math.min(options.itemsPerPage ?? 20, 64));
    const records = [];
    for (const key of selected) {
      const row = await this.backend.readRecord(key);
      if (row)
        records.push({
          ...row,
          id: decodeURIComponent(key.slice(this.prefix.length)),
        });
    }
    return {
      records,
      cursor: keys.length > selected.length ? selected.at(-1) : undefined,
    };
  }
  async cleanup() {
    const residuals: string[] = [];
    for (const key of this.keys)
      try {
        await this.backend.deleteRecord(key);
      } catch {
        residuals.push(key);
      }
    if (residuals.length)
      throw new Error(`HEALTH_CLEANUP_RESIDUALS:${residuals.join(",")}`);
    await this.backend.deleteRecord(this.manifestId);
    this.keys = [];
  }
}
