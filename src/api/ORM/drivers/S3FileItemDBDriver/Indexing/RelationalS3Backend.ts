import { relationalPartitionRelation } from "../../../../Indexing/rel/relationIdentity";
/** S3 conditional object IO for generic versioned relationship authority and mirrors. */
import {
  INDEX_ITEM_KINDS,
  buildIndexDocumentSortKey,
  decodeIndexDocumentSortKey,
  buildIndexScalarKey,
} from "../../../../Indexing/IndexTable";
import {
  RelationalIndexBackend,
  type RelationalIndexStorage,
  type RelationalStorageKey,
  type RelationalStorageRecord,
} from "../../../../Indexing/rel/RelationalIndexBackend";
import type { S3IndexObjectStore } from "./S3IndexObjectStore";
import { S3IndexRecordStore } from "./S3IndexRecordStore";
const collection = "relational-edge";
const physicalKey = (key: RelationalStorageKey) => ({
  pk: buildIndexScalarKey(
    INDEX_ITEM_KINDS.relationshipEdge,
    "entity",
    key.entityId,
    relationalPartitionRelation(key.direction, key.relation),
    key.direction,
  ),
  sk: buildIndexDocumentSortKey(key.otherId),
});
type RecordItem<T> = RelationalStorageRecord<T> & {
  pk: string;
  sk: string;
  kind: typeof INDEX_ITEM_KINDS.relationshipEdge;
};
/** S3 persistence exposes strongly read ascending objects; reverse copies are never authority. */
export const createRelationalS3Storage = <T = Record<string, unknown>>(
  store: S3IndexObjectStore,
): RelationalIndexStorage<T> => {
  const records = new S3IndexRecordStore(store);
  return {
    get: async (key) =>
      (await records.get<RecordItem<T>>(collection, physicalKey(key)))?.item,
    compareExchange: async (
      record,
      expectedVersion,
      expectedAuthorityVersion,
    ) =>
      records.putIfVersion(
        collection,
        {
          ...record,
          ...physicalKey(record),
          kind: INDEX_ITEM_KINDS.relationshipEdge,
        },
        expectedVersion,
        expectedAuthorityVersion === undefined
          ? undefined
          : { authorityVersion: expectedAuthorityVersion },
      ),
    query: async (query) => {
      const page = await records.listPartition<RecordItem<T>>(
        collection,
        physicalKey({ ...query, otherId: "" }).pk,
        {
          limit: query.limit,
          afterSortKey:
            query.after === undefined
              ? undefined
              : buildIndexDocumentSortKey(query.after),
        },
      );
      return {
        records: page.items,
        cursor: page.cursor,
        readCount: 1 + (page.evaluatedCount ?? query.limit),
        evaluatedCount: page.evaluatedCount,
        lastId:
          page.lastSortKey === undefined
            ? undefined
            : String(decodeIndexDocumentSortKey(page.lastSortKey)),
      };
    },
    list: async (options) => {
      const page = await records.listCollection<RecordItem<T>>(
        collection,
        options,
      );
      return {
        records: page.items.map((item) => ({
          ...item,
          diagnosticId: JSON.stringify([item.pk, item.sk]),
        })),
        cursor: page.cursor,
        evaluatedCount: page.evaluatedCount,
      };
    },
  };
};
/** S3 backend uses the shared authority/mirror strategy. */
export class RelationalS3Backend<
  T = Record<string, unknown>,
> extends RelationalIndexBackend<T> {
  constructor(config: { store: S3IndexObjectStore }) {
    super(createRelationalS3Storage<T>(config.store));
  }
}
