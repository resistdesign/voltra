import { OrderedKeyMap } from "../../common/OrderedKeyMap";
/**
 * @packageDocumentation
 *
 * Independent, inspectable in-memory structured indexing backend.
 */
import {
  buildIndexDocumentSortKey,
  encodeSortableIndexValue,
} from "../../../../Indexing/IndexTable";
import type { StructuredWriter } from "../../../../Indexing/structured/Handlers";
import type { StructuredSearchDependencies } from "../../../../Indexing/structured/SearchStructured";
import {
  buildStructuredDocFieldsItem,
  buildStructuredDocFieldsKey,
  buildStructuredRangeKey,
  buildStructuredRangePartitionKey,
  buildStructuredTermItem,
  buildStructuredRangeItem,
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
  INITIAL_STRUCTURED_OCCUPANCY_GENERATION,
  buildStructuredGenerationStateItem,
  buildStructuredGenerationStateKey,
  buildStructuredMissingItems,
  buildStructuredMissingPartitionKey,
  buildStructuredOccupancyItems,
  buildStructuredOccupancyPartitionKey,
  type StructuredMissingItem,
  type StructuredOccupancyBackfillDocument,
  type StructuredOccupancyGenerationState,
  type StructuredOccupancyItem,
  type StructuredWriteContext,
} from "../../../../Indexing/structured/StructuredOccupancy";
import { type StructuredStringTokenizerConfig } from "../../../../Indexing/structured/StructuredStringLike";
import {
  StructuredIndexWriter,
  type StructuredDerivedMutation,
  type StructuredWriterDependencies,
} from "../../../../Indexing/structured/StructuredWriter";
import type {
  StructuredQueryOptions,
  WhereValue,
} from "../../../../Indexing/structured/Types";
import type { DocId } from "../../../../Indexing/Types";

type StructuredIndexRecord =
  | StructuredDocFieldsItem
  | StructuredTermIndexItem
  | StructuredRangeIndexItem
  | StructuredOccupancyItem
  | StructuredMissingItem
  | StructuredOccupancyGenerationState;

type StructuredPage = {
  candidateIds: DocId[];
  lastEvaluatedKey?: string;
  orderValues?: WhereValue[];
};

const clone = <T>(value: T): T => structuredClone(value);
const recordKey = ({ pk, sk }: { pk: string; sk: string }): string =>
  JSON.stringify([pk, sk]);

const compareValues = (left: WhereValue, right: WhereValue): number => {
  const leftKey = encodeSortableIndexValue(left);
  const rightKey = encodeSortableIndexValue(right);
  return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
};

const decodeCursor = (
  cursor?: string,
): { pk: string; sk: string } | undefined => {
  if (!cursor) {
    return undefined;
  }
  try {
    const value = JSON.parse(cursor) as { pk?: unknown; sk?: unknown };
    if (typeof value.pk !== "string" || typeof value.sk !== "string") {
      throw new Error();
    }
    return { pk: value.pk, sk: value.sk };
  } catch {
    throw new Error("Invalid structured cursor token.");
  }
};

/**
 * In-memory structured backend with its own maps and query implementation.
 *
 * It shares only the neutral structured record builders used by every storage
 * implementation. It does not instantiate or depend on the cloud driver.
 */
export class StructuredInMemoryBackend
  implements StructuredSearchDependencies, StructuredWriter
{
  readonly supportsSeek = true as const;
  private readonly partitions = new Map<
    string,
    OrderedKeyMap<string, StructuredIndexRecord>
  >();
  private readonly records = new Map<string, StructuredIndexRecord>();
  private readonly indexWriter: StructuredIndexWriter;

  /**
   * @param tokenizer Optional tokenizer overrides for structured contains
   * indexing.
   */
  constructor(readonly tokenizer?: Partial<StructuredStringTokenizerConfig>) {
    this.indexWriter = new StructuredIndexWriter(
      this.createWriterDependencies(),
      { tokenizer },
    );
  }

  private createWriterDependencies(): StructuredWriterDependencies {
    return {
      loadDocFieldsState: async (
        docId: DocId,
        typeName?: string,
      ): Promise<StructuredDocFieldsState | undefined> => {
        const item = this.records.get(
          recordKey(buildStructuredDocFieldsKey(docId, typeName)),
        ) as StructuredDocFieldsItem | undefined;
        return item
          ? {
              fields: clone(item.fields),
              version: item.version,
              occupancyFields: item.occupancyFields
                ? clone(item.occupancyFields)
                : undefined,
            }
          : undefined;
      },
      putDocFieldsIfVersion: async (
        docId,
        expectedVersion,
        fields,
        occupancyFields,
        typeName,
      ) => {
        const key = recordKey(buildStructuredDocFieldsKey(docId, typeName));
        const current = this.records.get(key) as
          | StructuredDocFieldsItem
          | undefined;
        const currentVersion = current?.version;
        if (currentVersion !== expectedVersion) {
          return false;
        }
        this.put(
          buildStructuredDocFieldsItem(
            docId,
            fields,
            (expectedVersion ?? 0) + 1,
            occupancyFields,
            typeName,
          ),
        );
        return true;
      },
      putTermEntries: async (entries: StructuredTermIndexItem[]) => {
        for (const entry of entries) {
          this.put(entry);
        }
      },
      deleteTermEntries: async (entries: StructuredTermIndexKey[]) => {
        for (const entry of entries) {
          this.delete(entry);
        }
      },
      putRangeEntries: async (entries: StructuredRangeIndexItem[]) => {
        for (const entry of entries) {
          this.put(entry);
        }
      },
      deleteRangeEntries: async (entries: StructuredRangeIndexKey[]) => {
        for (const entry of entries) {
          this.delete(entry);
        }
      },
      loadOccupancyGenerationState: async () =>
        clone(this.getGenerationState()),
      writeDerivedEntries: async (mutation: StructuredDerivedMutation) => {
        for (const entry of [
          ...mutation.deleteTerms,
          ...mutation.deleteRanges,
          ...mutation.deleteMissing,
        ]) {
          this.delete(entry);
        }
        for (const entry of [
          ...mutation.putTerms,
          ...mutation.putRanges,
          ...mutation.putOccupancy,
          ...mutation.putMissing,
        ]) {
          this.put(entry);
        }
      },
    };
  }

  private put(record: StructuredIndexRecord): void {
    const item = clone(record);
    this.records.set(recordKey(item), item);
    let partition = this.partitions.get(item.pk);
    if (!partition) {
      partition = new OrderedKeyMap((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      this.partitions.set(item.pk, partition);
    }
    partition.set(item.sk, item);
  }

  private delete(record: { pk: string; sk: string }): void {
    this.records.delete(recordKey(record));
    this.partitions.get(record.pk)?.delete(record.sk);
  }

  private find<T extends StructuredIndexRecord>(
    predicate: (record: StructuredIndexRecord) => boolean,
  ): T[] {
    return Array.from(this.records.values()).filter(predicate) as T[];
  }

  private getGenerationState(): StructuredOccupancyGenerationState {
    const key = buildStructuredGenerationStateKey();
    return (
      (this.records.get(recordKey(key)) as
        | StructuredOccupancyGenerationState
        | undefined) ?? {
        ...key,
        kind: "sg",
        activeGeneration: INITIAL_STRUCTURED_OCCUPANCY_GENERATION,
        version: 0,
      }
    );
  }

  private partitionPage<T extends StructuredIndexRecord>(
    pk: string,
    options: StructuredQueryOptions,
    lower?: string,
    upper?: string,
    seek?: string,
  ): { items: T[]; cursor?: string } {
    const page = this.partitions.get(pk)?.page({
      limit: options.limit ?? 100,
      reverse: options.reverse,
      lower,
      upper,
      after: decodeCursor(options.cursor)?.sk ?? seek,
    });
    const items = (page?.values ?? []) as T[];
    const last = items.at(-1);
    return {
      items,
      cursor:
        page?.hasMore && last ? JSON.stringify({ pk, sk: last.sk }) : undefined,
    };
  }
  /** Native identity seek in one term partition. */
  readonly terms: StructuredSearchDependencies["terms"] = {
    list: async (options = {}) => {
      const cursor = options.cursor ? JSON.parse(options.cursor) : undefined;
      const rows = this.find<StructuredTermIndexItem>(
        (item) => item.kind === "st",
      )
        .sort((a, b) =>
          a.pk < b.pk
            ? -1
            : a.pk > b.pk
              ? 1
              : a.sk < b.sk
                ? -1
                : a.sk > b.sk
                  ? 1
                  : 0,
        )
        .filter(
          (item) =>
            !cursor ||
            item.pk > cursor.pk ||
            (item.pk === cursor.pk && item.sk > cursor.sk),
        );
      const items = rows.slice(0, options.limit ?? 100),
        last = items.at(-1);
      return {
        items,
        evaluatedCount: items.length,
        cursor:
          last && rows.length > items.length
            ? JSON.stringify({ pk: last.pk, sk: last.sk })
            : undefined,
      };
    },
    has: async (field, mode, value, id) =>
      this.records.has(
        recordKey(buildStructuredTermItem(field, value, mode, id)),
      ),
    query: async (field, mode, value, options = {}) => {
      const page = this.partitionPage<StructuredTermIndexItem>(
        buildStructuredTermKey(field, value, mode),
        options,
        undefined,
        undefined,
        options.after ? buildIndexDocumentSortKey(options.after.id) : undefined,
      );
      return {
        candidateIds: page.items.map((item) => item.docId),
        lastEvaluatedKey: page.cursor,
      };
    },
  };
  /** Native tuple seek in one range partition; no query-sized sorting or copy. */
  readonly ranges: StructuredSearchDependencies["ranges"] = {
    has: async (field, value, id) =>
      this.records.has(recordKey(buildStructuredRangeItem(field, value, id))),
    between: async (field, lower, upper, options = {}) =>
      this.rangePage(field, lower, upper, options),
    gte: async (field, lower, options = {}) =>
      this.rangePage(field, lower, undefined, options),
    lte: async (field, upper, options = {}) =>
      this.rangePage(field, undefined, upper, options),
    all: async (field, options = {}) =>
      this.rangePage(field, undefined, undefined, options),
  };
  private rangePage(
    field: string,
    lower: WhereValue | undefined,
    upper: WhereValue | undefined,
    options: StructuredQueryOptions,
  ): StructuredPage {
    const page = this.partitionPage<StructuredRangeIndexItem>(
      buildStructuredRangePartitionKey(field),
      options,
      lower === undefined ? undefined : `${serializeStructuredValue(lower)}#`,
      upper === undefined
        ? undefined
        : `${serializeStructuredValue(upper)}#\uffff`,
      options.after
        ? buildStructuredRangeKey(options.after.value!, options.after.id)
        : undefined,
    );
    return {
      candidateIds: page.items.map((item) => item.docId),
      orderValues: page.items.map((item) => item.value),
      lastEvaluatedKey: page.cursor,
    };
  }
  /** Inclusive cell seek within a single criterion chunk. */
  readonly occupancy: NonNullable<StructuredSearchDependencies["occupancy"]> = {
    getActiveGeneration: async () => this.getGenerationState().activeGeneration,
    query: async (
      generation,
      criterionField,
      sortField,
      lowerChunk,
      upperChunk,
      options = {},
    ) => {
      const cell =
        options.fromValue === undefined
          ? undefined
          : `${lowerChunk}#${encodeSortableIndexValue(options.fromValue)}`;
      const lower =
        cell && !options.reverse && cell > lowerChunk ? cell : lowerChunk;
      const upper =
        cell && options.reverse && cell < upperChunk ? cell : upperChunk;
      const page = this.partitionPage<StructuredOccupancyItem>(
        buildStructuredOccupancyPartitionKey(
          generation,
          criterionField,
          sortField,
        ),
        options,
        lower,
        upper,
      );
      return {
        cells: page.items.map(({ sortToken, sortValue }) => ({
          sortToken,
          sortValue,
        })),
        cursor: page.cursor,
      };
    },
  };
  /** Native identity seek in the final missing bucket. */
  readonly missing: NonNullable<StructuredSearchDependencies["missing"]> = {
    all: async (generation, sortField, options = {}) => {
      const page = this.partitionPage<StructuredMissingItem>(
        buildStructuredMissingPartitionKey(generation, sortField),
        options,
        undefined,
        undefined,
        options.after ? buildIndexDocumentSortKey(options.after.id) : undefined,
      );
      return {
        candidateIds: page.items.map((item) => item.docId),
        lastEvaluatedKey: page.cursor,
      };
    },
  };

  /** Canonical structured fields used by compound verification. */
  readonly documents: StructuredSearchDependencies["documents"] = {
    get: async (docId, typeName) => {
      const item = this.records.get(
        recordKey(buildStructuredDocFieldsKey(docId, typeName)),
      ) as StructuredDocFieldsItem | undefined;
      return item ? clone(item.fields) : undefined;
    },
    getMany: async (docIds, typeName) => {
      const fieldsById = new Map<DocId, StructuredDocFieldsRecord>();
      for (const docId of docIds) {
        const item = this.records.get(
          recordKey(buildStructuredDocFieldsKey(docId, typeName)),
        ) as StructuredDocFieldsItem | undefined;
        if (item) {
          fieldsById.set(docId, clone(item.fields));
        }
      }
      return fieldsById;
    },
    list: async (options = {}) => {
      const cursor = decodeCursor(options.cursor);
      const ordered = this.find<StructuredDocFieldsItem>(
        (record) => record.kind === "sd",
      )
        .slice()
        .sort((left, right) =>
          left.pk < right.pk
            ? -1
            : left.pk > right.pk
              ? 1
              : left.sk < right.sk
                ? -1
                : left.sk > right.sk
                  ? 1
                  : 0,
        );
      const probe =
        !cursor &&
        typeof options.probe === "number" &&
        Number.isFinite(options.probe)
          ? Math.max(0, Math.min(0.9999999999999999, options.probe))
          : undefined;
      const remaining = cursor
        ? ordered.filter(
            (item) =>
              item.pk > cursor.pk ||
              (item.pk === cursor.pk && item.sk > cursor.sk),
          )
        : probe === undefined
          ? ordered
          : ordered.slice(Math.floor(probe * ordered.length));
      const limit = Math.max(1, options.limit ?? 100);
      const items = remaining.slice(0, limit);
      const last = items[items.length - 1];

      return {
        documents: items.map((item) => ({
          ...(item.typeName !== undefined ? { typeName: item.typeName } : {}),
          docId: item.docId,
          fields: clone(item.fields),
          version: item.version,
        })),
        ...(last && items.length < remaining.length
          ? { cursor: JSON.stringify({ pk: last.pk, sk: last.sk }) }
          : {}),
      };
    },
  };

  /** Optional in-memory repair/compaction lifecycle. */
  readonly occupancyMaintenance = {
    getState: async () => clone(this.getGenerationState()),
    beginRebuild: async (generation: string) => {
      const state = this.getGenerationState();
      if (state.buildingGeneration) {
        throw new Error("A structured occupancy rebuild is already active.");
      }
      if (generation === state.activeGeneration) {
        throw new Error(
          "A rebuild generation must differ from the active generation.",
        );
      }
      this.put(
        buildStructuredGenerationStateItem(
          state.activeGeneration,
          generation,
          state.version + 1,
        ),
      );
    },
    backfillDocument: async (document: StructuredOccupancyBackfillDocument) => {
      const state = this.getGenerationState();
      if (!state.buildingGeneration) {
        throw new Error("No structured occupancy generation is building.");
      }
      for (const record of [
        ...buildStructuredOccupancyItems(
          state.buildingGeneration,
          document.fields,
          document.occupancyFields,
        ),
        ...buildStructuredMissingItems(
          state.buildingGeneration,
          document.docId,
          document.fields,
          document.occupancyFields,
        ),
      ]) {
        this.put(record);
      }
    },
    backfill: async (
      documents:
        | Iterable<StructuredOccupancyBackfillDocument>
        | AsyncIterable<StructuredOccupancyBackfillDocument>,
    ) => {
      let processedCount = 0;
      for await (const document of documents) {
        await this.occupancyMaintenance.backfillDocument(document);
        processedCount += 1;
      }
      return processedCount;
    },
    activateRebuild: async () => {
      const state = this.getGenerationState();
      if (!state.buildingGeneration) {
        throw new Error("No structured occupancy generation is building.");
      }
      this.put(
        buildStructuredGenerationStateItem(
          state.buildingGeneration,
          undefined,
          state.version + 1,
        ),
      );
    },
    retireGeneration: async (generation: string, fields: string[]) => {
      const state = this.getGenerationState();
      if (
        generation === state.activeGeneration ||
        generation === state.buildingGeneration
      ) {
        throw new Error(
          "Cannot retire an active structured occupancy generation.",
        );
      }
      const uniqueFields = Array.from(new Set(fields));
      const partitions = new Set([
        ...uniqueFields.map((field) =>
          buildStructuredMissingPartitionKey(generation, field),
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
      ]);
      const records = this.find((record) => partitions.has(record.pk));
      for (const record of records) {
        this.delete(record);
      }
      return records.length;
    },
  };

  /** Write canonical and derived records through the generic structured strategy. */
  async write(
    docId: DocId,
    fields: StructuredDocFieldsRecord,
    context: StructuredWriteContext = {},
  ): Promise<void> {
    await this.indexWriter.write(docId, fields, context);
  }

  /**
   * Begin an optional replacement-generation repair/compaction.
   *
   * @deprecated Prefer {@link occupancyMaintenance}.
   */
  async beginOccupancyRebuild(generation: string): Promise<void> {
    await this.occupancyMaintenance.beginRebuild(generation);
  }

  /**
   * Activate an optional replacement generation.
   *
   * @deprecated Prefer {@link occupancyMaintenance}.
   */
  async activateOccupancyRebuild(): Promise<void> {
    await this.occupancyMaintenance.activateRebuild();
  }

  /** Deep-cloned conceptual records stored by the in-memory backend. */
  snapshotIndexRecords(): Array<Record<string, unknown>> {
    return Array.from(this.records.values(), (record) => clone(record));
  }

  /** Deep-cloned keyed map of conceptual in-memory index records. */
  snapshotIndexRecordMap(): ReadonlyMap<string, Record<string, unknown>> {
    return new Map(
      Array.from(this.records, ([key, value]) => [key, clone(value)]),
    );
  }
}
