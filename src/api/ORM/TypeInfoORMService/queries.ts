/** One request-local adapter from canonical TypeInfo data to the generic set planner. */
import type {
  ListItemsConfig,
  ListItemsResults,
} from "../../../common/SearchTypes";
import { doesTypeInfoDataItemMatchSearchCriteria } from "../../../common/SearchUtils";
import {
  validateSearchCriteria,
  validateSearchFields,
} from "../../../common/SearchValidation";
import type { TypeInfoDataItem } from "../../../common/TypeParsing/TypeInfo";
import { qualifyIndexField } from "../../Indexing/fieldQualification";
import {
  DEFAULT_INDEX_SEARCH_LIMITS,
  normalizeOrderValue,
  QueryExecutionBudget,
  searchIndex,
  type CandidateExecutionBudget,
  type IndexExpression,
  type VerifiedIndexCandidate,
} from "../../Indexing/query";
import type { DocId } from "../../Indexing/Types";
import { criteriaToIndexExpression } from "../indexing/criteriaToIndexExpression";
import {
  canonicalQueryBackend,
  createCanonicalSource,
  readCanonicalBatch,
} from "./canonicalQueries";
import { getDriverInternal } from "./driverUtils";
import { buildIndexWriteContext } from "./indexFields";
import { getCleanItem, getCleanSelectedFields } from "./itemUtils";
import { emitListRoutingDecision } from "./observability";
import { validateQuery } from "./queryValidation";
import type { ORMServiceContext } from "./ServiceContext";
import {
  getIndexedFieldCapabilities,
  getTypeInfo,
  resolveIndexOrderBy,
} from "./typeInfoUtils";
import { validateReadOperation } from "./validation";

/** Globally ordered current canonical matches. Applications authorize callers in trusted handlers. */
export const list = async (
  service: ORMServiceContext,
  typeName: string,
  config: ListItemsConfig,
  selectedFields?: (keyof TypeInfoDataItem)[],
): Promise<ListItemsResults<Partial<TypeInfoDataItem>>> => {
  validateQuery(service, typeName, config, selectedFields);
  const selected = getCleanSelectedFields(service, typeName, selectedFields);
  validateReadOperation(service, typeName, selected);
  const info = getTypeInfo(service, typeName),
    primary = String(info.primaryField);
  const leaves = config.criteria ? validateSearchCriteria(config.criteria) : [];
  const validation = validateSearchFields(
    typeName,
    service.config.typeInfoMap,
    leaves,
    true,
  );
  if (!validation.valid) throw validation;
  const indexing = service.config.indexing;
  const limits = { ...DEFAULT_INDEX_SEARCH_LIMITS, ...indexing?.limits };
  const budget = new QueryExecutionBudget(limits);
  let expression: IndexExpression = { type: "all" };
  let compiled = !!indexing;
  if (config.criteria) {
    if (indexing) {
      try {
        expression = criteriaToIndexExpression(
          typeName,
          config.criteria,
          getIndexedFieldCapabilities(service, typeName),
          indexing.limits,
        )!;
      } catch (error: any) {
        if (
          error?.message !== "INDEXING_UNSUPPORTED_CRITERIA" ||
          !indexing.allowFullScanFallback
        )
          throw error;
        compiled = false;
        expression = { type: "canonical", criteria: config.criteria };
      }
    } else expression = { type: "canonical", criteria: config.criteria };
  }
  const driver = getDriverInternal(service, typeName),
    raw = new Map<DocId, Partial<TypeInfoDataItem>>();
  const eligible = new Map<
    DocId,
    { item: Partial<TypeInfoDataItem>; candidate: VerifiedIndexCandidate }
  >();
  const sort = config.sortFields ?? [];
  const verify = async (
    ids: DocId[],
    scope: CandidateExecutionBudget,
  ): Promise<VerifiedIndexCandidate[]> => {
    const missing = ids.filter((id) => !eligible.has(id));
    const records = await readCanonicalBatch(driver, missing, raw, scope);
    for (const [id, item] of records) {
      if (
        config.criteria &&
        !doesTypeInfoDataItemMatchSearchCriteria(
          config.criteria,
          item as TypeInfoDataItem,
          typeName,
          service.config.typeInfoMap,
        )
      )
        continue;
      eligible.set(id, {
        item,
        candidate: {
          id,
          order: sort.map((field) => normalizeOrderValue(item[field.field!])),
        },
      });
    }
    const cap =
      Math.max(limits.maxSortCandidates, config.itemsPerPage ?? 10) +
      limits.sourcePageSize;
    while (eligible.size > cap) eligible.delete(eligible.keys().next().value!);
    return ids.flatMap((id) =>
      eligible.has(id) ? [eligible.get(id)!.candidate] : [],
    );
  };
  const source = createCanonicalSource(driver, typeName, primary, raw);
  const allItems = {
    ...source,
    read: async (
      paging: Parameters<typeof source.read>[0],
      scope: CandidateExecutionBudget,
    ) => {
      const page = await source.read(paging, scope);
      return {
        candidates: await verify(
          page.candidates.map((candidate) => candidate.id),
          scope,
        ),
        cursor: page.cursor,
      };
    },
  };
  const items: Partial<TypeInfoDataItem>[] = [];
  const result = await searchIndex(
    indexing?.backend ?? canonicalQueryBackend(),
    expression,
    {
      typeName,
      idType:
        info.fields?.[primary]?.type === "string"
          ? "string"
          : info.fields?.[primary]?.type === "number"
            ? "number"
            : undefined,
      identityIndex: !!indexing?.backend.valueWriter,
      logicalQuery: {
        criteria: config.criteria,
        sortFields: config.sortFields,
      },
      limit: config.itemsPerPage,
      cursor: config.cursor,
      budget,
      limits: indexing?.limits,
      orderBy: resolveIndexOrderBy(service, typeName, sort),
      nativeOrderFields: indexing
        ? Object.entries(getIndexedFieldCapabilities(service, typeName))
            .filter(([, cap]) => cap.range)
            .map(([field, cap]) =>
              qualifyIndexField(typeName, cap.field ?? field),
            )
        : [],
      allItems,
      verifyCandidates: verify,
      onEmit: ({ id }) => {
        const entry = eligible.get(id);
        if (!entry)
          throw new Error(
            "Canonical result lost within bounded request cache.",
          );
        items.push(getCleanItem(service, typeName, entry.item, selected));
        eligible.delete(id);
      },
      occupancyFields: indexing
        ? buildIndexWriteContext(service, typeName).occupancyFields
        : undefined,
      tokenizer: indexing?.tokenizer,
    },
  );
  emitListRoutingDecision(
    service,
    typeName,
    compiled && config.criteria
      ? "indexed"
      : config.criteria
        ? "fullScanCompare"
        : "canonicalDriverList",
    compiled && config.criteria
      ? "indexedExpression"
      : config.criteria
        ? "criteriaWithoutIndexedPath"
        : "noCriteria",
    leaves.length,
    result.diagnostics,
  );
  return { items, cursor: result.cursor };
};
