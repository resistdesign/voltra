import { relationalPartitionRelation } from "../../../../Indexing/rel/relationIdentity";
/**
 * @packageDocumentation
 *
 * DynamoDB backend for relational edges. Stores each edge twice (out/in) to
 * support directional traversal with cursor-based paging.
 */
import type { DynamoQueryClient } from "./Types";
import {
  INDEX_ITEM_KINDS,
  INDEX_KEY_PARTS,
  buildIndexScalarKey,
  encodeIndexScalarIdentity,
  type IndexTableKey,
} from "../../../../Indexing/IndexTable";
import {
  INDEX_TABLE_KIND_ATTRIBUTE,
  INDEX_TABLE_PARTITION_KEY,
  INDEX_TABLE_SORT_KEY,
} from "../../../../Indexing/IndexTable";
import {
  assertDynamoIndexTableKey,
  assertIndexTableConfig,
  type IndexTableConfig,
} from "./IndexTable";
import {
  RelationalIndexBackend,
  type RelationalIndexStorage,
  type RelationalStorageKey,
  type RelationalStorageRecord,
} from "../../../../Indexing/rel/RelationalIndexBackend";
import {
  listDynamoIndexItemsByKind,
  hydrateDynamoIndexKeysStrongly,
} from "./MaintenanceEnumeration";
import type { Direction } from "../../../../Indexing/rel/Types";

type EdgeMetadata = Record<string, unknown>;

/**
 * DynamoDB key shape for relation edges.
 */
export type RelationEdgesDdbKey = IndexTableKey;

/**
 * DynamoDB item shape for relation edges.
 */
export type RelationEdgesDdbItem<
  TMetadata extends EdgeMetadata = EdgeMetadata,
> = RelationEdgesDdbKey & {
  /** Logical item kind in the shared physical table. */
  kind: typeof INDEX_ITEM_KINDS.relationshipEdge;
  /** Opposite entity id for consumer-facing edge reconstruction. */
  otherId: string;
  /**
   * Optional metadata stored with the edge.
   */
  metadata?: TMetadata;
};

/**
 * Schema metadata for relational edges stored in DynamoDB.
 */
export const relationEdgesSchema = {
  partitionKey: INDEX_TABLE_PARTITION_KEY,
  sortKey: INDEX_TABLE_SORT_KEY,
  kindAttribute: INDEX_TABLE_KIND_ATTRIBUTE,
  metadataAttribute: "metadata",
} as const;

/**
 * @deprecated Use {@link IndexTableConfig}. Relationship edges share the index table.
 */
export type RelationsTableNames = IndexTableConfig;

/**
 * Configuration for relational DynamoDB backends.
 *
 * Table names are required and should be injected per deployment.
 */
export type RelationsDdbConfig = {
  client: DynamoQueryClient;
  table: IndexTableConfig;
};

/**
 * Encode the partition key for relation edges.
 * @param entityId Source/target entity id.
 * @param relation Relation name.
 * @param direction Traversal direction.
 * @returns Encoded partition key for the relation edge.
 */
export function encodeRelationEdgePartitionKey(
  entityId: string,
  relation: string,
  direction: Direction | "state" | "locator",
): string {
  return buildIndexScalarKey(
    INDEX_ITEM_KINDS.relationshipEdge,
    "entity",
    entityId,
    relationalPartitionRelation(direction, relation),
    direction,
  );
}

/**
 * Build a DynamoDB key for a relation edge.
 * @param entityId Source/target entity id.
 * @param relation Relation name.
 * @param direction Traversal direction.
 * @param otherId Opposite entity id for the edge.
 * @returns Relation edge key for DynamoDB.
 */
export function buildRelationEdgeDdbKey(
  entityId: string,
  relation: string,
  direction: Direction | "state" | "locator",
  otherId: string,
): RelationEdgesDdbKey {
  return assertDynamoIndexTableKey({
    pk: encodeRelationEdgePartitionKey(entityId, relation, direction),
    sk: `${INDEX_KEY_PARTS.entity}#${encodeIndexScalarIdentity(otherId)}`,
  });
}

/**
 * Build a DynamoDB item for a relation edge.
 * @param entityId Source/target entity id.
 * @param relation Relation name.
 * @param direction Traversal direction.
 * @param otherId Opposite entity id for the edge.
 * @param metadata Optional metadata for the edge.
 * @returns Relation edge item for DynamoDB.
 */
export function buildRelationEdgeDdbItem<TMetadata extends EdgeMetadata>(
  entityId: string,
  relation: string,
  direction: Direction | "state" | "locator",
  otherId: string,
  metadata?: TMetadata,
): RelationEdgesDdbItem<TMetadata> {
  return {
    ...buildRelationEdgeDdbKey(entityId, relation, direction, otherId),
    kind: INDEX_ITEM_KINDS.relationshipEdge,
    otherId,
    ...(metadata !== undefined ? { metadata } : {}),
  };
}

/** Strong base-table reads, conditional versions and the existing maintenance GSI. */
export const createRelationEdgesDdbDependencies = <
  T extends EdgeMetadata = EdgeMetadata,
>(
  config: RelationsDdbConfig,
): RelationalIndexStorage<T> => {
  assertIndexTableConfig(config.table);
  const client = config.client,
    table = config.table.tableName;
  const keyFor = (key: RelationalStorageKey) =>
    buildRelationEdgeDdbKey(
      key.entityId,
      key.relation,
      key.direction,
      key.otherId,
    );
  return {
    getMany: async (keys) => {
      let readCount = 0;
      const rows = await hydrateDynamoIndexKeysStrongly(
        client,
        table,
        keys.map(keyFor),
        () => {
          readCount++;
        },
      );
      const byKey = new Map(
        rows.map((row) => [JSON.stringify([row.pk, row.sk]), row]),
      );
      return {
        records: keys.map((key) => {
          const physical = keyFor(key);
          return byKey.get(JSON.stringify([physical.pk, physical.sk])) as
            | RelationalStorageRecord<T>
            | undefined;
        }),
        readCount,
      };
    },
    get: async (key) =>
      (
        await client.getItem({
          TableName: table,
          Key: keyFor(key),
          ConsistentRead: true,
        })
      ).Item as RelationalStorageRecord<T> | undefined,
    compareExchange: async (
      record,
      expectedVersion,
      expectedAuthorityVersion,
    ) => {
      const result = await client.putItem({
        TableName: table,
        Item: {
          ...record,
          ...keyFor(record),
          kind: INDEX_ITEM_KINDS.relationshipEdge,
        },
        ConditionExpression:
          expectedVersion === undefined
            ? "attribute_not_exists(#version)"
            : expectedAuthorityVersion === undefined
              ? "#version = :expectedVersion"
              : "#version = :expectedVersion AND #authorityVersion = :expectedAuthorityVersion",
        ExpressionAttributeNames: {
          "#version": "version",
          ...(expectedAuthorityVersion === undefined
            ? {}
            : { "#authorityVersion": "authorityVersion" }),
        },
        ...(expectedVersion === undefined
          ? {}
          : {
              ExpressionAttributeValues: {
                ":expectedVersion": expectedVersion,
                ...(expectedAuthorityVersion === undefined
                  ? {}
                  : { ":expectedAuthorityVersion": expectedAuthorityVersion }),
              },
            }),
      });
      return !result.conditionFailed;
    },
    query: async (query) => {
      const result = await client.query({
        TableName: table,
        KeyConditionExpression: "#pk = :pk",
        ExpressionAttributeNames: { "#pk": "pk" },
        ExpressionAttributeValues: {
          ":pk": keyFor({ ...query, otherId: "" }).pk,
        },
        ConsistentRead: true,
        Limit: query.limit,
        ExclusiveStartKey:
          query.after === undefined
            ? undefined
            : keyFor({ ...query, otherId: query.after }),
      });
      return {
        records: (result.Items ?? []) as RelationalStorageRecord<T>[],
        cursor: result.LastEvaluatedKey
          ? JSON.stringify(result.LastEvaluatedKey)
          : undefined,
      };
    },
    list: async (options) => {
      const result = await listDynamoIndexItemsByKind({
        client,
        table: config.table,
        kind: INDEX_ITEM_KINDS.relationshipEdge,
        limit: options.limit,
        cursor: options.cursor ? JSON.parse(options.cursor) : undefined,
        hydrateBaseItems: true,
      });
      return {
        records: result.items.map((item) => ({
          ...item,
          diagnosticId: JSON.stringify([item.pk, item.sk]),
        })) as RelationalStorageRecord<T>[],
        cursor: result.cursor ? JSON.stringify(result.cursor) : undefined,
      };
    },
  };
};
/** Native DynamoDB relational backend; all strategy lives in the generic backend. */
export class RelationalDdbBackend<
  T extends EdgeMetadata = EdgeMetadata,
> extends RelationalIndexBackend<T> {
  constructor(storage: RelationalIndexStorage<T>) {
    super(storage);
  }
}
