/** Internal queries for TypeInfoORMService. */

import {
  ListItemsConfig,
  ListItemsResults,
  SearchCriteria,
} from "../../../common/SearchTypes";
import { doesTypeInfoDataItemMatchSearchCriteria } from "../../../common/SearchUtils";
import {
  validateSearchCriteria,
  validateSearchFields,
} from "../../../common/SearchValidation";
import {
  TypeInfoORMContext,
  TypeInfoORMServiceError,
} from "../../../common/TypeInfoORM";
import {
  TypeInfoDataItem,
  TypeOperation,
} from "../../../common/TypeParsing/TypeInfo";
import { DACAccessResult } from "../../DataAccessControl";
import {
  IndexQueryError,
  IndexQueryErrorCode,
  searchIndex,
} from "../../Indexing/query";
import { STRUCTURED_OPTIONAL_ORDER_REQUIRES_OCCUPANCY } from "../../Indexing/structured/Types";
import { executeDriverListItems } from "../ListItemUtils";
import { DATA_ITEM_DB_DRIVER_ERRORS } from "../drivers/common";
import { criteriaToIndexExpression } from "../indexing/criteriaToIndexExpression";
import type { ORMServiceContext } from "./ServiceContext";
import { getItemDACValidation } from "./access";
import {
  getCanonicalQueryUniverse,
  listByFullScanAndCompare,
} from "./canonicalQueries";
import { getDriverInternal } from "./driverUtils";
import { buildIndexWriteContext } from "./indexFields";
import { getCleanItem, getCleanSelectedFields } from "./itemUtils";
import { emitListRoutingDecision } from "./observability";
import { isQueryItemVisible, validateQueryAccess } from "./queryAccess";
import {
  getIndexedFieldCapabilities,
  getTypeInfo,
  resolveIndexOrderBy,
} from "./typeInfoUtils";
import { validateReadOperation } from "./validation";

/**
 * List items of the given type, with the given criteria.
 * @param typeName Type name to list.
 * @param config List configuration and criteria.
 * @param selectedFields Optional fields to select.
 * @returns List results with items and cursor.
 * */
export const list = async (
  service: ORMServiceContext,
  typeName: string,
  config: ListItemsConfig,
  selectedFields?: (keyof TypeInfoDataItem)[],
  context?: TypeInfoORMContext,
): Promise<ListItemsResults<Partial<TypeInfoDataItem>>> => {
  await validateQueryAccess(service, typeName, config, selectedFields, context);
  const cleanSelectedFields = getCleanSelectedFields(
    service,
    typeName,
    selectedFields,
  );

  validateReadOperation(service, typeName, cleanSelectedFields);

  const { typeInfoMap, useDAC, indexing } = service.config;
  const typeInfo = getTypeInfo(service, typeName);
  const { fields: {} = {} } = typeInfo;
  const { criteria, itemsPerPage, cursor, sortFields } = config;
  const fieldCriteria = criteria ? validateSearchCriteria(criteria) : [];
  const searchFieldValidationResults = validateSearchFields(
    typeName,
    typeInfoMap,
    fieldCriteria,
    true,
  );
  const { valid: searchFieldsValid } = searchFieldValidationResults;

  if (searchFieldsValid) {
    const hasCriteria = !!criteria;

    if (hasCriteria && indexing?.backend) {
      try {
        const expression = criteriaToIndexExpression(
          typeName,
          criteria,
          getIndexedFieldCapabilities(service, typeName),
        );
        if (!expression) {
          throw {
            message: TypeInfoORMServiceError.INDEXING_UNSUPPORTED_CRITERIA,
            typeName,
          };
        }

        const orderBy = resolveIndexOrderBy(service, typeName, sortFields);
        const queryDriver = getDriverInternal(service, typeName);
        const canonicalOrderValues = new Map<
          string | number,
          string | number | boolean | null | undefined
        >();
        const getOrderValue = sortFields?.[0]?.field
          ? (id: string | number) => canonicalOrderValues.get(id)
          : undefined;
        const filterCandidates = async (
          ids: Array<string | number>,
        ): Promise<Array<string | number>> => {
          const visible: Array<string | number> = [];
          for (const id of ids) {
            try {
              const item = await queryDriver.readItem(id);
              if (
                (await isQueryItemVisible(
                  service,
                  typeName,
                  item,
                  config,
                  context,
                )) &&
                doesTypeInfoDataItemMatchSearchCriteria(
                  criteria!,
                  item as TypeInfoDataItem,
                  typeName,
                  typeInfoMap,
                )
              ) {
                visible.push(id);
                if (sortFields?.[0]?.field)
                  canonicalOrderValues.set(
                    id,
                    item[sortFields[0].field] as
                      | string
                      | number
                      | boolean
                      | null
                      | undefined,
                  );
              }
            } catch (error: any) {
              if (error?.message !== DATA_ITEM_DB_DRIVER_ERRORS.ITEM_NOT_FOUND)
                throw error;
            }
          }
          return visible;
        };
        let canonicalUniverse: Promise<TypeInfoDataItem[]> | undefined;
        const evaluateCanonicalCriteria = async (
          expressionCriteria: SearchCriteria,
        ): Promise<Array<string | number>> => {
          canonicalUniverse ??= getCanonicalQueryUniverse(
            service,
            typeName,
            config,
            context,
          );
          const universe = await canonicalUniverse;
          return universe
            .filter((item) =>
              doesTypeInfoDataItemMatchSearchCriteria(
                expressionCriteria,
                item,
                typeName,
                typeInfoMap,
              ),
            )
            .map(
              (item) => item[String(typeInfo.primaryField)] as string | number,
            );
        };
        const planFingerprintParts = {
          fields: indexing.fieldsByType?.[typeName],
          roleId: context?.accessingRoleId,
          criteria,
          sortFields,
        };

        let page = await searchIndex(indexing.backend, expression, {
          typeName,
          evaluateCanonicalCriteria,
          filterCandidates,
          getOrderValue,
          limit: itemsPerPage,
          cursor,
          orderBy,
          occupancyFields: buildIndexWriteContext(service, typeName)
            .occupancyFields,
          tokenizer: indexing.tokenizer,
          limits: indexing.limits,
          planFingerprintParts,
        });
        emitListRoutingDecision(
          service,
          typeName,
          "indexed",
          "indexedExpression",
          fieldCriteria.length,
          page.diagnostics,
        );

        const driver = getDriverInternal(service, typeName);
        const items: Partial<TypeInfoDataItem>[] = [];
        const fieldsResourcesCache: Record<string, DACAccessResult>[] = [];

        while (true) {
          for (const docId of page.candidateIds) {
            try {
              const item = await driver.readItem(docId as any, undefined);

              if (
                !(await isQueryItemVisible(
                  service,
                  typeName,
                  item,
                  config,
                  context,
                )) ||
                !doesTypeInfoDataItemMatchSearchCriteria(
                  criteria,
                  item,
                  typeName,
                  typeInfoMap,
                )
              ) {
                continue;
              }

              if (useDAC) {
                const {
                  allowed: readAllowed,
                  denied: readDenied,
                  fieldsResources = {},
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

                fieldsResourcesCache.push(fieldsResources);
              }

              items.push(item);
            } catch (error: any) {
              if (
                error?.message === DATA_ITEM_DB_DRIVER_ERRORS.ITEM_NOT_FOUND
              ) {
                continue;
              }
              throw error;
            }
          }

          if (items.length >= (itemsPerPage ?? 10) || !page.cursor) {
            break;
          }

          page = await searchIndex(indexing.backend, expression, {
            typeName,
            evaluateCanonicalCriteria,
            filterCandidates,
            getOrderValue,
            limit: (itemsPerPage ?? 10) - items.length,
            cursor: page.cursor,
            orderBy,
            occupancyFields: buildIndexWriteContext(service, typeName)
              .occupancyFields,
            tokenizer: indexing.tokenizer,
            limits: indexing.limits,
            planFingerprintParts,
          });
        }

        const cleanedItems = items.map((item, index) => {
          const fieldsResources = useDAC
            ? fieldsResourcesCache[index]
            : undefined;

          return getCleanItem(
            service,
            typeName,
            item,
            fieldsResources,
            cleanSelectedFields,
          );
        });
        return {
          items: cleanedItems,
          cursor: page.cursor,
        };
      } catch (error: any) {
        const isUnsupportedQuery =
          error instanceof IndexQueryError &&
          (error.code === IndexQueryErrorCode.UNSUPPORTED_EXPRESSION ||
            error.code === IndexQueryErrorCode.UNSUPPORTED_ORDER);
        if (
          error?.message !==
            TypeInfoORMServiceError.INDEXING_UNSUPPORTED_CRITERIA &&
          error?.message !==
            TypeInfoORMServiceError.INDEXING_UNSUPPORTED_COMBINATION &&
          error?.message !== STRUCTURED_OPTIONAL_ORDER_REQUIRES_OCCUPANCY &&
          !isUnsupportedQuery
        ) {
          throw error;
        }
        if (!indexing.allowFullScanFallback) {
          throw error;
        }
        emitListRoutingDecision(
          service,
          typeName,
          "fullScanCompare",
          "indexedPathFailedOrUnsupported",
          fieldCriteria.length,
        );
        return listByFullScanAndCompare(
          service,
          typeName,
          config,
          cleanSelectedFields,
          useDAC,
          context,
        );
      }
    }

    if (hasCriteria) {
      emitListRoutingDecision(
        service,
        typeName,
        "fullScanCompare",
        "criteriaWithoutIndexedPath",
        fieldCriteria.length,
      );
      return listByFullScanAndCompare(
        service,
        typeName,
        config,
        cleanSelectedFields,
        useDAC,
        context,
      );
    }

    if (useDAC) {
      return listByFullScanAndCompare(
        service,
        typeName,
        config,
        cleanSelectedFields,
        useDAC,
        context,
      );
    }
    emitListRoutingDecision(
      service,
      typeName,
      "canonicalDriverList",
      "noCriteria",
      0,
    );
    const driver = getDriverInternal(service, typeName);
    const fieldsResourcesCache: Record<string, DACAccessResult>[] = [];
    const results = await executeDriverListItems(
      driver,
      config,
      useDAC
        ? async (item: Partial<TypeInfoDataItem>): Promise<boolean> => {
            const {
              allowed: readAllowed,
              denied: readDenied,
              fieldsResources = {},
            } = await getItemDACValidation(
              service,
              item,
              typeName,
              TypeOperation.READ,
              context,
            );
            const listDenied = readDenied || !readAllowed;

            if (!listDenied) {
              fieldsResourcesCache.push(fieldsResources);
            }

            return !listDenied;
          }
        : undefined,
      (item: Partial<TypeInfoDataItem>): Partial<TypeInfoDataItem> => {
        const fieldsResources: Record<string, DACAccessResult> | undefined =
          fieldsResourcesCache[fieldsResourcesCache.length - 1];

        return getCleanItem(
          service,
          typeName,
          item,
          fieldsResources,
          cleanSelectedFields,
        );
      },
      cleanSelectedFields,
    );

    return results;
  } else {
    throw searchFieldValidationResults;
  }
};
