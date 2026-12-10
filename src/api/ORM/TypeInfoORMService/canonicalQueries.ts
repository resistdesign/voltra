/** Canonical source and membership adapters for the single set execution engine. */
import type { TypeInfoDataItem } from "../../../common/TypeParsing/TypeInfo";
import type { DocId } from "../../Indexing/Types";
import { normalizeDocId } from "../../Indexing/docId";
import {
  IndexQueryError,
  IndexQueryErrorCode,
  type CandidateExecutionContext,
  type CandidateSource,
  type IndexBackend,
} from "../../Indexing/query";
import {
  DATA_ITEM_DB_DRIVER_ERRORS,
  type DataItemDBDriver,
} from "../drivers/common/Types";

/** An absent index capability is explicit; canonical queries still use the same planner. */
export const canonicalQueryBackend = (): IndexBackend => {
  const unsupported = async (): Promise<never> => {
    throw new IndexQueryError(
      IndexQueryErrorCode.UNSUPPORTED_EXPRESSION,
      "This service has no physical indexed traversal capability.",
    );
  };
  return {
    values: {
      terms: { query: unsupported },
      ranges: {
        all: unsupported,
        between: unsupported,
        gte: unsupported,
        lte: unsupported,
      },
    },
  };
};

/** Native identity seek when available; otherwise bounded exact enumeration only.
 * Physical enumeration receipts are private to this request and never public positions. */
export const createCanonicalSource = (
  driver: DataItemDBDriver<any, any>,
  typeName: string,
  primaryField: string,
  cache: Map<DocId, Partial<TypeInfoDataItem>>,
): CandidateSource => ({
  key: `canonical:${typeName}`,
  kind: "all",
  ordering: driver.listItemsByIdentity ? [] : undefined,
  read: async ({ limit, cursor, after }, execution) => {
    execution.read();
    const native = driver.listItemsByIdentity
      ? await driver.listItemsByIdentity({
          limit,
          after: cursor ? JSON.parse(cursor) : after?.id,
        })
      : undefined;
    if (native?.hasMore && !native.items.length)
      throw new IndexQueryError(
        IndexQueryErrorCode.NON_ADVANCING_SOURCE,
        "Canonical identity source did not provide a position.",
      );
    const page = native
      ? {
          items: native.items,
          cursor: native.hasMore
            ? JSON.stringify(native.items.at(-1)?.[primaryField])
            : undefined,
        }
      : await driver.listItems({ itemsPerPage: limit, cursor });
    if (page.items.length > limit)
      throw new IndexQueryError(
        IndexQueryErrorCode.INVALID_SOURCE_PAGE,
        "Canonical source exceeded its requested batch.",
      );
    execution.examine(page.items.length);
    cache.clear();
    return {
      candidates: page.items.map((item) => {
        const id = normalizeDocId(item[primaryField], primaryField);
        cache.set(id, item);
        return { id };
      }),
      cursor: page.cursor,
    };
  },
});

/** Prefer a native batch read; fallback fan-out is bounded by the source batch. */
export const readCanonicalBatch = async (
  driver: DataItemDBDriver<any, any>,
  ids: DocId[],
  cache: Map<DocId, Partial<TypeInfoDataItem>>,
  execution: CandidateExecutionContext,
): Promise<Map<DocId, Partial<TypeInfoDataItem>>> => {
  const output = new Map<DocId, Partial<TypeInfoDataItem>>();
  const missing: DocId[] = [];
  for (const id of ids) {
    const value = cache.get(id);
    if (value) output.set(id, value);
    else missing.push(id);
  }
  if (driver.readItems && missing.length) {
    execution.read();
    let reads = 0;
    for (const [id, item] of await driver.readItems(missing, {
      onRead: () => {
        if (reads++ > 0) execution.read();
      },
    }))
      output.set(id, item);
  } else
    for (const id of missing) {
      execution.read();
      try {
        output.set(id, await driver.readItem(id));
      } catch (error: any) {
        if (error?.message !== DATA_ITEM_DB_DRIVER_ERRORS.ITEM_NOT_FOUND)
          throw error;
      }
    }
  return output;
};
