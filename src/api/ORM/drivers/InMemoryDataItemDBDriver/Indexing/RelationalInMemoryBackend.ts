import { relationalPartitionRelation } from "../../../../Indexing/rel/relationIdentity";
/** Memory persistence for the same versioned relationship contract as cloud drivers. */
import { OrderedKeyMap } from "../../common/OrderedKeyMap";
import {
  RelationalIndexBackend,
  type RelationalIndexStorage,
  type RelationalStorageKey,
  type RelationalStorageRecord,
} from "../../../../Indexing/rel/RelationalIndexBackend";
const keyOf = (key: RelationalStorageKey) =>
  JSON.stringify([key.entityId, key.relation, key.direction, key.otherId]);
/** Inspectable memory IO, useful for deterministic failure/concurrency conformance. */
export class InMemoryRelationalIndexStorage<
  T = Record<string, unknown>,
> implements RelationalIndexStorage<T> {
  readonly records = new OrderedKeyMap<string, RelationalStorageRecord<T>>(
    (a, b) => (a < b ? -1 : a > b ? 1 : 0),
  );
  private readonly partitions = new Map<
    string,
    OrderedKeyMap<string, RelationalStorageRecord<T>>
  >();
  private partition(key: Omit<RelationalStorageKey, "otherId">) {
    return JSON.stringify([
      key.entityId,
      relationalPartitionRelation(key.direction, key.relation),
      key.direction,
    ]);
  }
  get(key: RelationalStorageKey) {
    return structuredClone(this.records.get(keyOf(key)));
  }
  getMany(keys: RelationalStorageKey[]) {
    return {
      records: keys.map((key) => this.get(key)),
      readCount: keys.length ? 1 : 0,
    };
  }
  compareExchange(
    record: RelationalStorageRecord<T>,
    expectedVersion?: number,
    expectedAuthorityVersion?: number,
  ) {
    if (
      this.records.get(keyOf(record))?.version !== expectedVersion ||
      (expectedAuthorityVersion !== undefined &&
        this.records.get(keyOf(record))?.authorityVersion !==
          expectedAuthorityVersion)
    )
      return false;
    const stored = structuredClone(record);
    this.records.set(keyOf(record), stored);
    const partitionKey = this.partition(record),
      partition =
        this.partitions.get(partitionKey) ??
        new OrderedKeyMap<string, RelationalStorageRecord<T>>();
    partition.set(record.otherId, stored);
    this.partitions.set(partitionKey, partition);
    return true;
  }
  query(
    query: Omit<RelationalStorageKey, "otherId"> & {
      limit: number;
      after?: string;
    },
  ) {
    const page = this.partitions
      .get(this.partition(query))
      ?.page({ limit: query.limit, after: query.after });
    return {
      records: structuredClone(page?.values ?? []),
      cursor: page?.hasMore ? page.values.at(-1)?.otherId : undefined,
    };
  }
  list(options: { limit: number; cursor?: string }) {
    const page = this.records.page({
      limit: options.limit,
      after: options.cursor,
    });
    return {
      records: structuredClone(page.values),
      cursor: page.hasMore ? keyOf(page.values.at(-1)!) : undefined,
    };
  }
}
/** Native memory backend; no alternative relationship semantics. */
export class RelationalInMemoryBackend<
  T = Record<string, unknown>,
> extends RelationalIndexBackend<T> {
  constructor(storage = new InMemoryRelationalIndexStorage<T>()) {
    super(storage);
  }
}
