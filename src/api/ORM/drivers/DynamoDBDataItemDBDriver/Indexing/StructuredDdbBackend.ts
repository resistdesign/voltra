/**
 * @packageDocumentation
 *
 * DynamoDB-backed structured indexing reader/writer implementations.
 */
import {
  buildIndexDocumentSortKey,
  encodeSortableIndexValue,
  INDEX_ITEM_KINDS,
} from "../../../../Indexing/IndexTable";
import type {
  StructuredDocumentListOptions,
  StructuredDocumentPage,
  StructuredSearchDependencies,
} from "../../../../Indexing/structured/SearchStructured";
import {
  buildStructuredDocFieldsItem,
  buildStructuredDocFieldsKey,
  buildStructuredRangeKey,
  buildStructuredRangePartitionKey,
  buildStructuredTermItem,
  buildStructuredTermKey,
  serializeStructuredValue,
  type StructuredDocFieldsItem,
  type StructuredDocFieldsRecord,
  type StructuredDocFieldsState,
  type StructuredRangeIndexItem,
  type StructuredRangeIndexKey,
  type StructuredTermIndexItem,
  type StructuredTermIndexKey,
} from "../../../../Indexing/structured/StructuredIndexRecords";
import {
  buildStructuredGenerationStateItem,
  buildStructuredGenerationStateKey,
  buildStructuredMissingItems,
  buildStructuredMissingPartitionKey,
  buildStructuredOccupancyItems,
  buildStructuredOccupancyPartitionKey,
  INITIAL_STRUCTURED_OCCUPANCY_GENERATION,
  type StructuredOccupancyBackfillDocument,
  type StructuredOccupancyGenerationState,
  type StructuredOccupancyItem,
} from "../../../../Indexing/structured/StructuredOccupancy";
import type { StructuredStringTokenizerConfig } from "../../../../Indexing/structured/StructuredStringLike";
import type { StructuredDerivedMutation } from "../../../../Indexing/structured/StructuredWriter";
import {
  StructuredIndexWriter,
  type StructuredWriterDependencies,
  type StructuredWriterOptions,
} from "../../../../Indexing/structured/StructuredWriter";
import type {
  StructuredQueryOptions,
  WhereValue,
} from "../../../../Indexing/structured/Types";
import type { DocId } from "../../../../Indexing/Types";
import { IndexMutationCoordinator } from "./IndexMutationCoordinator";
import {
  assertDynamoIndexSortKey,
  assertIndexTableConfig,
  type IndexTableConfig,
} from "./IndexTable";
import { listDynamoIndexItemsByKind } from "./MaintenanceEnumeration";
import {
  structuredDocFieldsSchema,
  structuredRangeIndexSchema,
  structuredTermIndexSchema,
} from "./StructuredSchema";
import type {
  DynamoQueryClient,
  KeysAndAttributes,
  WriteRequest,
} from "./Types";

type DynamoKey = Record<string, unknown>;

const STRUCTURED_DOCUMENT_BATCH_GET_LIMIT = 100;
const STRUCTURED_DOCUMENT_BATCH_GET_MAX_ATTEMPTS = 8;
const indexKeyIdentity = (key: DynamoKey): string =>
  JSON.stringify([key.pk, key.sk]);

/**
 * @deprecated Use {@link IndexTableConfig}. All structured records share one table.
 */
export type StructuredTableNames = IndexTableConfig;

/**
 * Configuration for structured DynamoDB backends.
 *
 * One table name is required and should be injected per deployment.
 */
export type StructuredDdbConfig = {
  client: DynamoQueryClient;
  table: IndexTableConfig;
  writerOptions?: StructuredWriterOptions;
  tokenizer?: Partial<StructuredStringTokenizerConfig>;
  /** Shared coordinator for compatible derived writes. */
  mutationCoordinator?: IndexMutationCoordinator;
};

const decodeCursorKey = (cursor?: string): DynamoKey | undefined => {
  if (!cursor) {
    return undefined;
  }

  try {
    const parsed = JSON.parse(cursor) as DynamoKey;
    if (!parsed || typeof parsed !== "object") {
      throw new Error("Invalid structured cursor token.");
    }
    return parsed;
  } catch (_error) {
    throw new Error("Invalid structured cursor token.");
  }
};

const encodeCursorKey = (key?: DynamoKey): string | undefined =>
  key ? JSON.stringify(key) : undefined;

const buildRangeLowerKey = (value: WhereValue): string =>
  assertDynamoIndexSortKey(`${serializeStructuredValue(value)}#`);

const buildRangeUpperKey = (value: WhereValue): string =>
  assertDynamoIndexSortKey(`${serializeStructuredValue(value)}#\uffff`);

/**
 * Read-only structured queries against DynamoDB term/range indexes.
 */
export class StructuredDdbReader implements StructuredSearchDependencies {
  readonly supportsSeek = true as const;
  private readonly client: DynamoQueryClient;
  private readonly termTableName: string;
  private readonly rangeTableName: string;
  private readonly docFieldsTableName: string;
  private readonly table: IndexTableConfig;
  readonly tokenizer?: Partial<StructuredStringTokenizerConfig>;

  /**
   * @param config DynamoDB config for the unified index table.
   */
  constructor(config: StructuredDdbConfig) {
    assertIndexTableConfig(config.table);
    this.client = config.client;
    this.termTableName = config.table.tableName;
    this.rangeTableName = config.table.tableName;
    this.docFieldsTableName = config.table.tableName;
    this.table = config.table;
    this.tokenizer = config.tokenizer;
  }

  /**
   * Term query implementation for structured search.
   */
  terms = {
    list: async (options: StructuredDocumentListOptions = {}) => {
      const page = await listDynamoIndexItemsByKind({
        client: this.client,
        table: this.table,
        kind: INDEX_ITEM_KINDS.structuredTerm,
        cursor: decodeCursorKey(options.cursor),
        limit: options.limit ?? 100,
        hydrateBaseItems: true,
      });
      const items = page.items as StructuredTermIndexItem[];
      return {
        items,
        cursor: encodeCursorKey(page.cursor),
        evaluatedCount: items.length,
      };
    },
    has: async (
      field: string,
      mode: "eq" | "contains",
      value: WhereValue,
      id: DocId,
    ) =>
      !!(
        await this.client.getItem({
          TableName: this.termTableName,
          ConsistentRead: true,
          Key: {
            pk: buildStructuredTermKey(field, value, mode),
            sk: buildStructuredTermItem(field, value, mode, id).sk,
          },
        })
      ).Item,
    /**
     * @param field Field name to query.
     * @param mode Term match mode.
     * @param value Value to match.
     * @param options Optional paging options.
     * @returns Candidate page with optional cursor token.
     */
    query: async (
      field: string,
      mode: "eq" | "contains",
      value: WhereValue,
      options: StructuredQueryOptions = {},
    ): Promise<{
      candidateIds: DocId[];
      lastEvaluatedKey?: string;
      orderValues?: WhereValue[];
    }> => {
      const termKey = buildStructuredTermKey(field, value, mode);
      const response = await this.client.query({
        TableName: this.termTableName,
        KeyConditionExpression: "#termKey = :termKey",
        ExpressionAttributeNames: {
          "#termKey": structuredTermIndexSchema.partitionKey,
        },
        ExpressionAttributeValues: {
          ":termKey": termKey,
        },
        ExclusiveStartKey:
          decodeCursorKey(options.cursor) ??
          (options.after
            ? {
                pk: buildStructuredTermKey(field, value, mode),
                sk: buildIndexDocumentSortKey(options.after.id),
              }
            : undefined),
        Limit: options.limit,
        ScanIndexForward: !options.reverse,
      });

      const items = (response.Items ?? []) as StructuredTermIndexItem[];
      const candidateIds = items.map((item) => item.docId);

      return {
        candidateIds,
        lastEvaluatedKey: encodeCursorKey(response.LastEvaluatedKey),
      };
    },
  };

  hasPostings: NonNullable<StructuredSearchDependencies["hasPostings"]> =
    async (postings) => {
      const keys = postings.map(({ pk, sk }) => ({ pk, sk }));
      const table = this.termTableName;
      for (
        let offset = 0;
        offset < keys.length;
        offset += STRUCTURED_DOCUMENT_BATCH_GET_LIMIT
      ) {
        const batch = keys.slice(
          offset,
          offset + STRUCTURED_DOCUMENT_BATCH_GET_LIMIT,
        );
        let pending: Record<string, KeysAndAttributes> | undefined = {
          [table]: { Keys: batch, ConsistentRead: true },
        };
        let found = 0;
        for (let attempt = 0; pending?.[table]?.Keys.length; attempt++) {
          if (attempt >= STRUCTURED_DOCUMENT_BATCH_GET_MAX_ATTEMPTS) {
            throw new Error("Structured posting read did not complete");
          }
          const result = await this.client.batchGetItem({
            RequestItems: pending,
          });
          found += result.Responses?.[table]?.length ?? 0;
          pending = result.UnprocessedKeys;
        }
        if (found !== batch.length) return false;
      }
      return true;
    };

  /**
   * Range query implementation for structured search.
   */
  ranges: StructuredSearchDependencies["ranges"] = {
    /**
     * @param field Field name to query.
     * @param lower Inclusive lower bound.
     * @param upper Inclusive upper bound.
     * @param options Optional paging options.
     * @returns Candidate page with optional cursor token.
     */
    between: async (
      field: string,
      lower: WhereValue,
      upper: WhereValue,
      options: StructuredQueryOptions = {},
    ): Promise<{
      candidateIds: DocId[];
      lastEvaluatedKey?: string;
      orderValues?: WhereValue[];
    }> => {
      const response = await this.client.query({
        TableName: this.rangeTableName,
        KeyConditionExpression:
          "#field = :field AND #rangeKey BETWEEN :lower AND :upper",
        ExpressionAttributeNames: {
          "#field": structuredRangeIndexSchema.partitionKey,
          "#rangeKey": structuredRangeIndexSchema.sortKey,
        },
        ExpressionAttributeValues: {
          ":field": buildStructuredRangePartitionKey(field),
          ":lower": buildRangeLowerKey(lower),
          ":upper": buildRangeUpperKey(upper),
        },
        ExclusiveStartKey:
          decodeCursorKey(options.cursor) ??
          (options.after
            ? {
                pk: buildStructuredRangePartitionKey(field),
                sk: buildStructuredRangeKey(
                  options.after.value!,
                  options.after.id,
                ),
              }
            : undefined),
        Limit: options.limit,
        ScanIndexForward: !options.reverse,
      });

      const items = (response.Items ?? []) as StructuredRangeIndexItem[];
      const candidateIds = items.map((item) => item.docId);

      return {
        candidateIds,
        orderValues: items.map((item) => item.value),
        lastEvaluatedKey: encodeCursorKey(response.LastEvaluatedKey),
      };
    },
    /**
     * @param field Field name to query.
     * @param lower Inclusive lower bound.
     * @param options Optional paging options.
     * @returns Candidate page with optional cursor token.
     */
    gte: async (
      field: string,
      lower: WhereValue,
      options: StructuredQueryOptions = {},
    ): Promise<{
      candidateIds: DocId[];
      lastEvaluatedKey?: string;
      orderValues?: WhereValue[];
    }> => {
      const response = await this.client.query({
        TableName: this.rangeTableName,
        KeyConditionExpression: "#field = :field AND #rangeKey >= :lower",
        ExpressionAttributeNames: {
          "#field": structuredRangeIndexSchema.partitionKey,
          "#rangeKey": structuredRangeIndexSchema.sortKey,
        },
        ExpressionAttributeValues: {
          ":field": buildStructuredRangePartitionKey(field),
          ":lower": buildRangeLowerKey(lower),
        },
        ExclusiveStartKey:
          decodeCursorKey(options.cursor) ??
          (options.after
            ? {
                pk: buildStructuredRangePartitionKey(field),
                sk: buildStructuredRangeKey(
                  options.after.value!,
                  options.after.id,
                ),
              }
            : undefined),
        Limit: options.limit,
        ScanIndexForward: !options.reverse,
      });

      const items = (response.Items ?? []) as StructuredRangeIndexItem[];
      const candidateIds = items.map((item) => item.docId);

      return {
        candidateIds,
        orderValues: items.map((item) => item.value),
        lastEvaluatedKey: encodeCursorKey(response.LastEvaluatedKey),
      };
    },
    /**
     * @param field Field name to query.
     * @param upper Inclusive upper bound.
     * @param options Optional paging options.
     * @returns Candidate page with optional cursor token.
     */
    lte: async (
      field: string,
      upper: WhereValue,
      options: StructuredQueryOptions = {},
    ): Promise<{
      candidateIds: DocId[];
      lastEvaluatedKey?: string;
      orderValues?: WhereValue[];
    }> => {
      const response = await this.client.query({
        TableName: this.rangeTableName,
        KeyConditionExpression: "#field = :field AND #rangeKey <= :upper",
        ExpressionAttributeNames: {
          "#field": structuredRangeIndexSchema.partitionKey,
          "#rangeKey": structuredRangeIndexSchema.sortKey,
        },
        ExpressionAttributeValues: {
          ":field": buildStructuredRangePartitionKey(field),
          ":upper": buildRangeUpperKey(upper),
        },
        ExclusiveStartKey:
          decodeCursorKey(options.cursor) ??
          (options.after
            ? {
                pk: buildStructuredRangePartitionKey(field),
                sk: buildStructuredRangeKey(
                  options.after.value!,
                  options.after.id,
                ),
              }
            : undefined),
        Limit: options.limit,
        ScanIndexForward: !options.reverse,
      });

      const items = (response.Items ?? []) as StructuredRangeIndexItem[];
      const candidateIds = items.map((item) => item.docId);

      return {
        candidateIds,
        orderValues: items.map((item) => item.value),
        lastEvaluatedKey: encodeCursorKey(response.LastEvaluatedKey),
      };
    },
    /** Traverse a scalar field in native range-key order. */
    all: async (
      field: string,
      options: StructuredQueryOptions = {},
    ): Promise<{
      candidateIds: DocId[];
      lastEvaluatedKey?: string;
      orderValues?: WhereValue[];
    }> => {
      const response = await this.client.query({
        TableName: this.rangeTableName,
        KeyConditionExpression: "#field = :field",
        ExpressionAttributeNames: {
          "#field": structuredRangeIndexSchema.partitionKey,
        },
        ExpressionAttributeValues: {
          ":field": buildStructuredRangePartitionKey(field),
        },
        ExclusiveStartKey:
          decodeCursorKey(options.cursor) ??
          (options.after
            ? {
                pk: buildStructuredRangePartitionKey(field),
                sk: buildStructuredRangeKey(
                  options.after.value!,
                  options.after.id,
                ),
              }
            : undefined),
        Limit: options.limit,
        ScanIndexForward: !options.reverse,
      });
      const items = (response.Items ?? []) as StructuredRangeIndexItem[];
      return {
        candidateIds: items.map((item) => item.docId),
        orderValues: items.map((item) => item.value),
        lastEvaluatedKey: encodeCursorKey(response.LastEvaluatedKey),
      };
    },
  };

  /** Sparse criterion-chunk/sort-token occupancy queries. */
  occupancy: NonNullable<StructuredSearchDependencies["occupancy"]> = {
    getActiveGeneration: async (): Promise<string | undefined> => {
      const response = await this.client.getItem({
        TableName: this.docFieldsTableName,
        Key: buildStructuredGenerationStateKey(),
        ConsistentRead: true,
      });
      return (
        (response.Item as StructuredOccupancyGenerationState | undefined)
          ?.activeGeneration ?? INITIAL_STRUCTURED_OCCUPANCY_GENERATION
      );
    },
    query: async (
      generation,
      criterionField,
      sortField,
      lowerChunk,
      upperChunk,
      options = {},
    ) => {
      const cellKey =
        options.fromValue === undefined
          ? undefined
          : `${lowerChunk}#${encodeSortableIndexValue(options.fromValue)}`;
      const seekLower =
        cellKey && !options.reverse && cellKey > lowerChunk
          ? cellKey
          : lowerChunk;
      const seekUpper =
        cellKey && options.reverse && cellKey < upperChunk
          ? cellKey
          : upperChunk;
      const response = await this.client.query({
        TableName: this.rangeTableName,
        KeyConditionExpression: "#pk = :pk AND #sk BETWEEN :lower AND :upper",
        ExpressionAttributeNames: { "#pk": "pk", "#sk": "sk" },
        ExpressionAttributeValues: {
          ":pk": buildStructuredOccupancyPartitionKey(
            generation,
            criterionField,
            sortField,
          ),
          ":lower": assertDynamoIndexSortKey(seekLower),
          ":upper": assertDynamoIndexSortKey(seekUpper),
        },
        ExclusiveStartKey: decodeCursorKey(options.cursor),
        Limit: options.limit,
        ScanIndexForward: !options.reverse,
      });
      const items = (response.Items ?? []) as StructuredOccupancyItem[];
      return {
        cells: items.map(({ sortToken, sortValue }) => ({
          sortToken,
          sortValue,
        })),
        cursor: encodeCursorKey(response.LastEvaluatedKey),
      };
    },
  };

  /** Documents whose eligible sort field is currently missing. */
  missing: NonNullable<StructuredSearchDependencies["missing"]> = {
    all: async (generation, sortField, options = {}) => {
      const response = await this.client.query({
        TableName: this.rangeTableName,
        KeyConditionExpression: "#pk = :pk",
        ExpressionAttributeNames: { "#pk": "pk" },
        ExpressionAttributeValues: {
          ":pk": buildStructuredMissingPartitionKey(generation, sortField),
        },
        ExclusiveStartKey:
          decodeCursorKey(options.cursor) ??
          (options.after
            ? {
                pk: buildStructuredMissingPartitionKey(generation, sortField),
                sk: buildIndexDocumentSortKey(options.after.id),
              }
            : undefined),
        Limit: options.limit,
        ScanIndexForward: !options.reverse,
      });
      const items = (response.Items ?? []) as Array<{ docId: DocId }>;
      return {
        candidateIds: items.map((item) => item.docId),
        lastEvaluatedKey: encodeCursorKey(response.LastEvaluatedKey),
      };
    },
  };

  /** Canonical structured fields used for exact candidate verification. */
  documents = {
    get: async (
      docId: DocId,
      typeName?: string,
    ): Promise<StructuredDocFieldsRecord | undefined> => {
      const response = await this.client.getItem({
        TableName: this.docFieldsTableName,
        Key: buildStructuredDocFieldsKey(docId, typeName),
        ConsistentRead: true,
      });
      return (response.Item as StructuredDocFieldsItem | undefined)?.fields;
    },
    getMany: async (
      docIds: DocId[],
      typeName?: string,
    ): Promise<ReadonlyMap<DocId, StructuredDocFieldsRecord>> => {
      const fieldsById = new Map<DocId, StructuredDocFieldsRecord>();

      const uniqueDocIds = Array.from(new Set(docIds));

      for (
        let offset = 0;
        offset < uniqueDocIds.length;
        offset += STRUCTURED_DOCUMENT_BATCH_GET_LIMIT
      ) {
        const chunk = uniqueDocIds.slice(
          offset,
          offset + STRUCTURED_DOCUMENT_BATCH_GET_LIMIT,
        );
        const keyedDocs = chunk.map((docId) => ({
          docId,
          key: buildStructuredDocFieldsKey(docId, typeName),
        }));
        const docIdByKey = new Map(
          keyedDocs.map(({ docId, key }) => [indexKeyIdentity(key), docId]),
        );
        let pending: Record<string, KeysAndAttributes> | undefined = {
          [this.docFieldsTableName]: {
            Keys: keyedDocs.map(({ key }) => key),
          },
        };

        for (
          let attempt = 0;
          (pending?.[this.docFieldsTableName]?.Keys.length ?? 0) > 0 &&
          attempt < STRUCTURED_DOCUMENT_BATCH_GET_MAX_ATTEMPTS;
          attempt += 1
        ) {
          const requestItems = pending;
          if (!requestItems) {
            break;
          }
          const response = await this.client.batchGetItem({
            RequestItems: requestItems,
          });
          for (const item of (response.Responses?.[this.docFieldsTableName] ??
            []) as StructuredDocFieldsItem[]) {
            fieldsById.set(item.docId, item.fields);
          }
          pending = response.UnprocessedKeys;
        }

        const fallback = await Promise.all(
          (pending?.[this.docFieldsTableName]?.Keys ?? []).map(async (key) => {
            const docId = docIdByKey.get(indexKeyIdentity(key));
            return docId === undefined
              ? undefined
              : {
                  docId,
                  fields: await this.documents.get(docId, typeName),
                };
          }),
        );
        for (const result of fallback) {
          if (result?.fields) {
            fieldsById.set(result.docId, result.fields);
          }
        }
      }

      return fieldsById;
    },
    list: async (
      options: StructuredDocumentListOptions = {},
    ): Promise<StructuredDocumentPage> => {
      const page = await listDynamoIndexItemsByKind({
        client: this.client,
        table: this.table,
        kind: INDEX_ITEM_KINDS.structuredDocument,
        cursor: decodeCursorKey(options.cursor),
        probe: options.probe,
        limit: Math.max(1, options.limit ?? 100),
        hydrateBaseItems: true,
      });
      const items = page.items as StructuredDocFieldsItem[];

      return {
        documents: items.map((item) => ({
          ...(item.typeName !== undefined ? { typeName: item.typeName } : {}),
          docId: item.docId,
          fields: item.fields ?? {},
          version:
            typeof item.version === "number" && Number.isFinite(item.version)
              ? item.version
              : 0,
        })),
        cursor: encodeCursorKey(page.cursor),
      };
    },
  };
}

class StructuredDdbWriterDependencies implements StructuredWriterDependencies {
  private readonly client: DynamoQueryClient;
  private readonly termTableName: string;
  private readonly rangeTableName: string;
  private readonly docFieldsTableName: string;
  private readonly mutationCoordinator: IndexMutationCoordinator;

  constructor(config: StructuredDdbConfig) {
    assertIndexTableConfig(config.table);
    this.client = config.client;
    this.termTableName = config.table.tableName;
    this.rangeTableName = config.table.tableName;
    this.docFieldsTableName = config.table.tableName;
    this.mutationCoordinator =
      config.mutationCoordinator ?? new IndexMutationCoordinator(config.client);
  }

  async loadDocFieldsState(
    docId: DocId,
    typeName?: string,
  ): Promise<StructuredDocFieldsState | undefined> {
    const response = await this.client.getItem({
      TableName: this.docFieldsTableName,
      Key: buildStructuredDocFieldsKey(docId, typeName),
      ConsistentRead: true,
    });

    if (!response.Item) {
      return undefined;
    }

    const item = response.Item as {
      fields?: StructuredDocFieldsRecord;
      version?: number;
      occupancyFields?: StructuredDocFieldsState["occupancyFields"];
    };
    if (!item.fields) {
      return undefined;
    }

    return {
      fields: item.fields,
      version:
        typeof item.version === "number" && Number.isFinite(item.version)
          ? item.version
          : 0,
      occupancyFields: item.occupancyFields,
    };
  }

  async putDocFieldsIfVersion(
    docId: DocId,
    expectedVersion: number | undefined,
    fields: StructuredDocFieldsRecord,
    occupancyFields?: StructuredDocFieldsState["occupancyFields"],
    typeName?: string,
  ): Promise<boolean> {
    if (typeof expectedVersion === "undefined") {
      const createResult = await this.client.putItem({
        TableName: this.docFieldsTableName,
        Item: buildStructuredDocFieldsItem(
          docId,
          fields,
          1,
          occupancyFields,
          typeName,
        ),
        ConditionExpression: "attribute_not_exists(#pk)",
        ExpressionAttributeNames: {
          "#pk": structuredDocFieldsSchema.partitionKey,
        },
      });

      return !createResult.conditionFailed;
    }

    const nextVersion = expectedVersion + 1;
    const updateResult = await this.client.putItem({
      TableName: this.docFieldsTableName,
      Item: buildStructuredDocFieldsItem(
        docId,
        fields,
        nextVersion,
        occupancyFields,
        typeName,
      ),
      ConditionExpression:
        "(#version = :expectedVersion) OR (attribute_not_exists(#version) AND :expectedVersion = :zero)",
      ExpressionAttributeNames: {
        "#version": structuredDocFieldsSchema.versionAttribute,
      },
      ExpressionAttributeValues: {
        ":expectedVersion": expectedVersion,
        ":zero": 0,
      },
    });

    return !updateResult.conditionFailed;
  }

  async putTermEntries(entries: StructuredTermIndexItem[]): Promise<void> {
    await this.batchWrite(
      entries.map((entry) => ({
        tableName: this.termTableName,
        request: { PutRequest: { Item: entry } },
      })),
    );
  }

  async deleteTermEntries(entries: StructuredTermIndexKey[]): Promise<void> {
    await this.batchWrite(
      entries.map((entry) => ({
        tableName: this.termTableName,
        request: {
          DeleteRequest: {
            Key: {
              [structuredTermIndexSchema.partitionKey]: entry.pk,
              [structuredTermIndexSchema.sortKey]: entry.sk,
            },
          },
        },
      })),
    );
  }

  async putRangeEntries(entries: StructuredRangeIndexItem[]): Promise<void> {
    await this.batchWrite(
      entries.map((entry) => ({
        tableName: this.rangeTableName,
        request: { PutRequest: { Item: entry } },
      })),
    );
  }

  async deleteRangeEntries(entries: StructuredRangeIndexKey[]): Promise<void> {
    await this.batchWrite(
      entries.map((entry) => ({
        tableName: this.rangeTableName,
        request: {
          DeleteRequest: {
            Key: {
              [structuredRangeIndexSchema.partitionKey]: entry.pk,
              [structuredRangeIndexSchema.sortKey]: entry.sk,
            },
          },
        },
      })),
    );
  }

  async loadOccupancyGenerationState(): Promise<
    StructuredOccupancyGenerationState | undefined
  > {
    const response = await this.client.getItem({
      TableName: this.docFieldsTableName,
      Key: buildStructuredGenerationStateKey(),
      ConsistentRead: true,
    });
    return (
      (response.Item as StructuredOccupancyGenerationState | undefined) ?? {
        ...buildStructuredGenerationStateKey(),
        kind: "sg",
        activeGeneration: INITIAL_STRUCTURED_OCCUPANCY_GENERATION,
        version: 0,
      }
    );
  }

  async writeDerivedEntries(
    mutation: StructuredDerivedMutation,
  ): Promise<void> {
    const requests: Array<{
      tableName: string;
      request: WriteRequest;
    }> = [];
    const put = (items: Array<Record<string, unknown>>) => {
      for (const item of items) {
        requests.push({
          tableName: this.docFieldsTableName,
          request: { PutRequest: { Item: item } },
        });
      }
    };
    const remove = (items: Array<{ pk: string; sk: string }>) => {
      for (const item of items) {
        requests.push({
          tableName: this.docFieldsTableName,
          request: { DeleteRequest: { Key: { pk: item.pk, sk: item.sk } } },
        });
      }
    };

    remove(mutation.deleteTerms);
    remove(mutation.deleteRanges);
    remove(mutation.deleteMissing);
    put(mutation.putTerms);
    put(mutation.putRanges);
    put(mutation.putOccupancy);
    put(mutation.putMissing);
    await this.batchWrite(requests);
  }

  private async batchWrite(
    requests: Array<{ tableName: string; request: Record<string, unknown> }>,
  ): Promise<void> {
    await this.mutationCoordinator.write(
      requests.map(({ tableName, request }) => ({
        tableName,
        request: request as WriteRequest,
      })),
    );
  }
}

/** Explicit lifecycle operations for occupancy rebuilds and activation. */
export class StructuredDdbOccupancyMaintenance {
  private readonly tableName: string;
  private readonly mutationCoordinator: IndexMutationCoordinator;

  constructor(private readonly config: StructuredDdbConfig) {
    assertIndexTableConfig(config.table);
    this.tableName = config.table.tableName;
    this.mutationCoordinator =
      config.mutationCoordinator ?? new IndexMutationCoordinator(config.client);
  }

  /** Load the current generation pointer, synthesizing the normal active generation. */
  async getState(): Promise<StructuredOccupancyGenerationState> {
    const response = await this.config.client.getItem({
      TableName: this.tableName,
      Key: buildStructuredGenerationStateKey(),
      ConsistentRead: true,
    });
    return (
      (response.Item as StructuredOccupancyGenerationState | undefined) ?? {
        ...buildStructuredGenerationStateKey(),
        kind: "sg",
        activeGeneration: INITIAL_STRUCTURED_OCCUPANCY_GENERATION,
        version: 0,
      }
    );
  }

  private async compareAndSwap(
    expectedVersion: number | undefined,
    next: StructuredOccupancyGenerationState,
  ): Promise<void> {
    const result = await this.config.client.putItem({
      TableName: this.tableName,
      Item: next,
      ...(expectedVersion === undefined
        ? {
            ConditionExpression: "attribute_not_exists(#pk)",
            ExpressionAttributeNames: { "#pk": "pk" },
          }
        : {
            ConditionExpression: "#version = :expectedVersion",
            ExpressionAttributeNames: { "#version": "version" },
            ExpressionAttributeValues: { ":expectedVersion": expectedVersion },
          }),
    });
    if (result.conditionFailed) {
      throw new Error("Structured occupancy generation changed concurrently.");
    }
  }

  /** Open a separate building generation; ordinary writers then dual-write. */
  async beginRebuild(generation: string): Promise<void> {
    const state = await this.getState();
    if (state.buildingGeneration) {
      throw new Error("A structured occupancy rebuild is already active.");
    }
    if (generation === state.activeGeneration) {
      throw new Error(
        "A rebuild generation must differ from the active generation.",
      );
    }
    await this.compareAndSwap(
      state.version === 0 ? undefined : state.version,
      buildStructuredGenerationStateItem(
        state.activeGeneration,
        generation,
        state.version + 1,
      ),
    );
  }

  /** Idempotently add one canonical document to the building generation. */
  async backfillDocument(
    document: StructuredOccupancyBackfillDocument,
  ): Promise<void> {
    const state = await this.getState();
    if (!state.buildingGeneration) {
      throw new Error("No structured occupancy generation is building.");
    }
    const items = buildStructuredOccupancyItems(
      state.buildingGeneration,
      document.fields,
      document.occupancyFields,
    );
    const missing = buildStructuredMissingItems(
      state.buildingGeneration,
      document.docId,
      document.fields,
      document.occupancyFields,
    );
    const requests = [...items, ...missing].map((item) => ({
      PutRequest: { Item: item },
    }));
    await this.mutationCoordinator.write(
      requests.map((request) => ({ tableName: this.tableName, request })),
    );
  }

  /** Backfill canonical snapshots idempotently into the building generation. */
  async backfill(
    documents:
      | Iterable<StructuredOccupancyBackfillDocument>
      | AsyncIterable<StructuredOccupancyBackfillDocument>,
  ): Promise<number> {
    let processedCount = 0;
    for await (const document of documents) {
      await this.backfillDocument(document);
      processedCount += 1;
    }
    return processedCount;
  }

  /** Activate the completed generation; old cursors immediately become stale. */
  async activateRebuild(): Promise<void> {
    const state = await this.getState();
    if (!state.buildingGeneration) {
      throw new Error("No structured occupancy generation is building.");
    }
    await this.compareAndSwap(
      state.version,
      buildStructuredGenerationStateItem(
        state.buildingGeneration,
        undefined,
        state.version + 1,
      ),
    );
  }

  /** Physically reclaim an inactive generation after its zero-retention switch. */
  async retireGeneration(
    generation: string,
    fields: string[],
  ): Promise<number> {
    const state = await this.getState();
    if (
      generation === state.activeGeneration ||
      generation === state.buildingGeneration
    ) {
      throw new Error(
        "Cannot retire an active structured occupancy generation.",
      );
    }
    const uniqueFields = Array.from(new Set(fields));
    const partitions = [
      ...uniqueFields.map((sortField) =>
        buildStructuredMissingPartitionKey(generation, sortField),
      ),
      ...uniqueFields.flatMap((criterionField) =>
        uniqueFields
          .filter((sortField) => sortField !== criterionField)
          .map((sortField) =>
            buildStructuredOccupancyPartitionKey(
              generation,
              criterionField,
              sortField,
            ),
          ),
      ),
    ];
    let deletedCount = 0;
    for (const partition of partitions) {
      let cursor: DynamoKey | undefined;
      do {
        const response = await this.config.client.query({
          TableName: this.tableName,
          KeyConditionExpression: "#pk = :pk",
          ExpressionAttributeNames: { "#pk": "pk" },
          ExpressionAttributeValues: { ":pk": partition },
          ExclusiveStartKey: cursor,
          Limit: 250,
        });
        const requests = (response.Items ?? []).map((item) => ({
          DeleteRequest: { Key: { pk: item.pk, sk: item.sk } },
        }));
        await this.mutationCoordinator.write(
          requests.map((request) => ({ tableName: this.tableName, request })),
        );
        deletedCount += requests.length;
        cursor = response.LastEvaluatedKey;
      } while (cursor);
    }
    return deletedCount;
  }
}

/**
 * Convenience wrapper that exposes both the reader and writer.
 */
export class StructuredDdbBackend {
  /**
   * Reader implementation for structured queries.
   */
  readonly reader: StructuredSearchDependencies;
  /**
   * Writer implementation for structured indexing.
   */
  readonly writer: StructuredIndexWriter;
  /** Explicit occupancy rebuild/activation operations. */
  readonly occupancyMaintenance: StructuredDdbOccupancyMaintenance;

  /**
   * @param config DynamoDB config for the unified index table.
   */
  constructor(config: StructuredDdbConfig) {
    this.reader = new StructuredDdbReader(config);
    this.writer = new StructuredIndexWriter(
      new StructuredDdbWriterDependencies(config),
      {
        ...config.writerOptions,
        tokenizer: config.writerOptions?.tokenizer ?? config.tokenizer,
      },
    );
    this.occupancyMaintenance = new StructuredDdbOccupancyMaintenance(config);
  }
}
