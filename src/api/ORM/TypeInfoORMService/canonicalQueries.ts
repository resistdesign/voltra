/** Internal canonical queries for TypeInfoORMService. */

import { ListItemsConfig, ListItemsResults } from "../../../common/SearchTypes";
import {
  doesTypeInfoDataItemMatchSearchCriteria,
  getSortedItems,
} from "../../../common/SearchUtils";
import { TypeInfoORMContext } from "../../../common/TypeInfoORM";
import {
  TypeInfoDataItem,
  TypeOperation,
} from "../../../common/TypeParsing/TypeInfo";
import { DACAccessResult } from "../../DataAccessControl";
import {
  fingerprintIndexQuery,
  IndexQueryError,
  IndexQueryErrorCode,
} from "../../Indexing/query";
import { DATA_ITEM_DB_DRIVER_ERRORS } from "../drivers/common";
import type { ORMServiceContext } from "./ServiceContext";
import { getItemDACValidation } from "./access";
import { getDriverInternal } from "./driverUtils";
import { getCleanItem } from "./itemUtils";
import { isQueryItemVisible } from "./queryAccess";

/**
 * @returns Encoded cursor for full-scan compare pagination.
 */
export const encodeFullScanCompareCursor = (
  /**
   * Next offset in filtered/sorted results.
   */
  offset: number,
  queryFingerprint: string,
): string =>
  JSON.stringify({ fullScanCompareOffset: offset, queryFingerprint });

/**
 * @returns Decoded offset for full-scan compare pagination.
 */
export const decodeFullScanCompareCursor = (
  /**
   * Cursor from list config.
   */
  cursor: string | undefined,
  queryFingerprint: string,
): number => {
  if (!cursor) {
    return 0;
  }

  try {
    const parsed = JSON.parse(cursor) as {
      fullScanCompareOffset?: number;
      queryFingerprint?: string;
    };
    const offset = parsed.fullScanCompareOffset;

    if (
      !Number.isSafeInteger(offset) ||
      (offset as number) < 0 ||
      parsed.queryFingerprint !== queryFingerprint
    ) {
      throw new Error("Invalid full scan cursor offset");
    }

    return offset as number;
  } catch (_error) {
    throw {
      message: DATA_ITEM_DB_DRIVER_ERRORS.INVALID_CURSOR,
      cursor,
    };
  }
};

/** Enumerate a complete bounded canonical typed universe before complementing. */
export const getCanonicalQueryUniverse = async (
  service: ORMServiceContext,
  typeName: string,
  config: ListItemsConfig,
  context?: TypeInfoORMContext,
): Promise<TypeInfoDataItem[]> => {
  const driver = getDriverInternal(service, typeName);
  const allItems: Partial<TypeInfoDataItem>[] = [];
  let scanCursor: string | undefined;
  let pages = 0;

  while (true) {
    if (++pages > (service.config.indexing?.limits?.maxBackendPages ?? 256)) {
      throw new IndexQueryError(
        IndexQueryErrorCode.BUDGET_EXCEEDED,
        "Canonical query exceeds its page budget.",
      );
    }
    const page = await driver.listItems({
      itemsPerPage: 250,
      cursor: scanCursor,
    });

    allItems.push(...(page.items ?? []));
    if (
      allItems.length >
      (service.config.indexing?.limits?.maxCandidates ?? 10_000)
    ) {
      throw new IndexQueryError(
        IndexQueryErrorCode.BUDGET_EXCEEDED,
        "Canonical query exceeds its record budget.",
      );
    }

    if (!page.cursor) break;
    if (page.cursor === scanCursor)
      throw new Error("CANONICAL_QUERY_CURSOR_STALLED");

    scanCursor = page.cursor;
  }

  const visible: TypeInfoDataItem[] = [];
  for (const item of allItems) {
    if (await isQueryItemVisible(service, typeName, item, config, context))
      visible.push(item as TypeInfoDataItem);
  }
  return visible;
};

/** Evaluate only after establishing the complete query's visible universe. */
export const getCanonicalQueryItems = async (
  service: ORMServiceContext,
  typeName: string,
  config: ListItemsConfig,
  context?: TypeInfoORMContext,
): Promise<TypeInfoDataItem[]> => {
  const universe = await getCanonicalQueryUniverse(
    service,
    typeName,
    config,
    context,
  );
  return config.criteria
    ? universe.filter((item) =>
        doesTypeInfoDataItemMatchSearchCriteria(
          config.criteria!,
          item,
          typeName,
          service.config.typeInfoMap,
        ),
      )
    : universe;
};

/**
 * Execute a criteria list via full scan + in-memory compare.
 *
 * This is the universal fallback strategy for criteria/operators that are not
 * supported by indexed query planners.
 *
 * @returns List results with cursor.
 */
export const listByFullScanAndCompare = async (
  service: ORMServiceContext,
  /**
   * Type name to list.
   */
  typeName: string,
  /**
   * Original list config.
   */
  config: ListItemsConfig,
  /**
   * Selected fields for cleaned response.
   */
  cleanSelectedFields: (keyof TypeInfoDataItem)[] | undefined,
  /**
   * Whether DAC checks are enabled.
   */
  useDAC: boolean,
  /**
   * Optional request context.
   */
  context?: TypeInfoORMContext,
): Promise<ListItemsResults<Partial<TypeInfoDataItem>>> => {
  const { sortFields, itemsPerPage = 10, cursor } = config;
  const filtered = await getCanonicalQueryItems(
    service,
    typeName,
    config,
    context,
  );
  const sorted = getSortedItems(sortFields, filtered);
  const queryFingerprint = fingerprintIndexQuery({
    typeName,
    criteria: config.criteria,
    sortFields,
    roleId: context?.accessingRoleId,
  });
  let index = decodeFullScanCompareCursor(cursor, queryFingerprint);
  const cleanedItems: Partial<TypeInfoDataItem>[] = [];

  while (index < sorted.length && cleanedItems.length < itemsPerPage) {
    const item = sorted[index] as Partial<TypeInfoDataItem>;
    index += 1;

    let fieldsResources: Record<string, DACAccessResult> | undefined;

    if (useDAC) {
      const {
        allowed: readAllowed,
        denied: readDenied,
        fieldsResources: nextFieldsResources = {},
      } = await getItemDACValidation(
        service,
        item,
        typeName,
        TypeOperation.READ,
        context,
      );
      const listDenied = readDenied || !readAllowed;

      if (listDenied) {
        continue;
      }

      fieldsResources = nextFieldsResources;
    }

    cleanedItems.push(
      getCleanItem(
        service,
        typeName,
        item,
        fieldsResources,
        cleanSelectedFields,
      ),
    );
  }

  return {
    items: cleanedItems,
    cursor:
      index < sorted.length
        ? encodeFullScanCompareCursor(index, queryFingerprint)
        : undefined,
  };
};
