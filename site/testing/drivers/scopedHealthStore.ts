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
  private readonly backend = new DriverHealthStore(
    new MeasuredDemoDriver(
      readHealthTableNameFromEnv(process.env),
      "id",
      ddbClient,
    ),
  );
  private readonly prefix: string;
  private readonly manifestId: string;
  private keys: string[] = [];
  private sequence = 0;
  constructor(run: string) {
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
    for (const key of this.keys) await this.backend.deleteRecord(key);
    await this.backend.deleteRecord(this.manifestId);
    this.keys = [];
  }
}
