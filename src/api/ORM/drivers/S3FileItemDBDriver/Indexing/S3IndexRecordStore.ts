import type { IndexTableKey } from "../../../../Indexing/IndexTable";
import type {
  S3IndexObjectListOptions,
  S3IndexObjectStore,
} from "./S3IndexObjectStore";

export type S3IndexRecord = IndexTableKey & Record<string, unknown>;

export type S3IndexRecordPage<T extends S3IndexRecord = S3IndexRecord> = {
  items: T[];
  cursor?: string;
  /** Last physically evaluated logical sort key, even if its object disappeared during hydration. */
  lastSortKey?: string;
  evaluatedCount?: number;
};

export type S3IndexRecordQueryOptions = S3IndexObjectListOptions & {
  reverse?: boolean;
  /** Logical sort key to resume strictly after. */
  afterSortKey?: string;
  /** Include exactly this cell if present, then continue strictly past its encoded object key. */
  inclusiveSortKey?: string;
};

const segment = (value: string): string => encodeURIComponent(value);

const encodeAscendingOrder = (value: string): string => {
  const bytes = new TextEncoder().encode(value);
  return (
    Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("") +
    "00"
  );
};

const encodeDescendingOrder = (value: string): string => {
  const bytes = new TextEncoder().encode(value);
  return (
    Array.from(bytes, (byte) =>
      (255 - byte).toString(16).padStart(2, "0"),
    ).join("") + "ff"
  );
};

const collectionPrefix = (collection: string, reverse = false): string =>
  `${segment(collection)}/${reverse ? "desc" : "asc"}/`;

const partitionPrefix = (
  collection: string,
  pk: string,
  reverse = false,
): string => `${collectionPrefix(collection, reverse)}${segment(pk)}/`;

const recordKey = (
  collection: string,
  key: IndexTableKey,
  reverse = false,
): string =>
  `${partitionPrefix(collection, key.pk, reverse)}${
    reverse ? encodeDescendingOrder(key.sk) : encodeAscendingOrder(key.sk)
  }.json`;

/**
 * Driver-local mapping from Voltra logical index records to ordered S3 objects.
 *
 * Every logical record is mirrored under ascending and descending physical
 * keys so bounded reverse traversal does not require an unbounded S3 scan.
 */
export class S3IndexRecordStore {
  constructor(private readonly store: S3IndexObjectStore) {}

  async get<T extends S3IndexRecord>(
    collection: string,
    key: IndexTableKey,
  ): Promise<{ item: T; etag?: string } | undefined> {
    const record = await this.store.get<T>(recordKey(collection, key));
    return record
      ? {
          item: record.value,
          ...(record.etag ? { etag: record.etag } : {}),
        }
      : undefined;
  }

  async put<T extends S3IndexRecord>(
    collection: string,
    item: T,
  ): Promise<void> {
    await this.store.put(recordKey(collection, item), item);
    await this.store.put(recordKey(collection, item, true), item);
  }

  async putIfVersion<T extends S3IndexRecord & { version: number }>(
    collection: string,
    item: T,
    expectedVersion: number | undefined,
    expectedAttributes?: Partial<T>,
  ): Promise<boolean> {
    const current = await this.get<T>(collection, item);
    if (
      expectedAttributes &&
      Object.entries(expectedAttributes).some(
        ([key, value]) => current?.item[key] !== value,
      )
    )
      return false;

    if (expectedVersion === undefined) {
      if (current) {
        return false;
      }
      const result = await this.store.put(recordKey(collection, item), item, {
        ifNoneMatch: true,
      });
      if (result.conditionFailed) {
        return false;
      }
      await this.store.put(recordKey(collection, item, true), item);
      return true;
    }

    if (!current || current.item.version !== expectedVersion || !current.etag) {
      return false;
    }

    const result = await this.store.put(recordKey(collection, item), item, {
      ifMatch: current.etag,
    });
    if (result.conditionFailed) {
      return false;
    }
    await this.store.put(recordKey(collection, item, true), item);
    return true;
  }

  async delete(collection: string, key: IndexTableKey): Promise<void> {
    await this.store.delete(recordKey(collection, key));
    await this.store.delete(recordKey(collection, key, true));
  }

  async putMany<T extends S3IndexRecord>(
    collection: string,
    items: T[],
  ): Promise<void> {
    for (const item of items) {
      await this.put(collection, item);
    }
  }

  async deleteMany(collection: string, keys: IndexTableKey[]): Promise<void> {
    for (const key of keys) {
      await this.delete(collection, key);
    }
  }

  async listPartition<T extends S3IndexRecord>(
    collection: string,
    pk: string,
    options: S3IndexRecordQueryOptions = {},
  ): Promise<S3IndexRecordPage<T>> {
    const reverse = !!options.reverse;
    const prefix = partitionPrefix(collection, pk, reverse);
    let cursor = options.cursor;
    let afterSortKey = options.afterSortKey;
    if (cursor?.startsWith('{"s3Seek":')) {
      afterSortKey = (JSON.parse(cursor) as { s3Seek: string }).s3Seek;
      cursor = undefined;
    }
    const point =
      !options.cursor && options.inclusiveSortKey !== undefined
        ? await this.store.get<T>(
            recordKey(
              collection,
              { pk, sk: options.inclusiveSortKey },
              reverse,
            ),
          )
        : undefined;
    if (point && options.limit === 1)
      return {
        items: [point.value],
        cursor: JSON.stringify({ s3Seek: options.inclusiveSortKey }),
      };
    if (!options.cursor && options.inclusiveSortKey !== undefined)
      afterSortKey = options.inclusiveSortKey;
    const page = await this.store.list(prefix, {
      limit:
        point && options.limit !== undefined
          ? options.limit - 1
          : options.limit,
      cursor,
      afterKey: afterSortKey
        ? recordKey(collection, { pk, sk: afterSortKey }, reverse)
        : undefined,
    });
    const values = await Promise.all(
      page.keys.map((key) => this.store.get<T>(key)),
    );
    const lastPhysical = page.keys.at(-1);
    const encoded = lastPhysical?.slice(prefix.length, -5);
    const lastSortKey = encoded
      ? new TextDecoder("utf-8", { fatal: true }).decode(
          Uint8Array.from(encoded.slice(0, -2).match(/../g) ?? [], (hex) => {
            const value = Number.parseInt(hex, 16);
            return reverse ? 255 - value : value;
          }),
        )
      : point?.value.sk;
    return {
      lastSortKey,
      evaluatedCount: page.keys.length + (point ? 1 : 0),
      items: [
        ...(point ? [point.value] : []),
        ...values.flatMap((entry) => (entry ? [entry.value] : [])),
      ],
      ...(page.cursor ? { cursor: page.cursor } : {}),
    };
  }

  async listCollection<T extends S3IndexRecord>(
    collection: string,
    options: S3IndexObjectListOptions = {},
  ): Promise<S3IndexRecordPage<T>> {
    const page = await this.store.list(collectionPrefix(collection), options);
    const values = await Promise.all(
      page.keys.map((key) => this.store.get<T>(key)),
    );
    return {
      evaluatedCount: page.keys.length,
      items: values.flatMap((entry) => (entry ? [entry.value] : [])),
      ...(page.cursor ? { cursor: page.cursor } : {}),
    };
  }
}
