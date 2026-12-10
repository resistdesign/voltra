/** One request-local adapter from canonical TypeInfo data to the generic set planner. */
import type {
  ListItemsConfig,
  ListItemsResults,
} from "../../../common/SearchTypes";
import { createQuerySets } from "./querySets";
import {
  validateSearchCriteria,
  validateSearchFields,
} from "../../../common/SearchValidation";
import type { TypeInfoDataItem } from "../../../common/TypeParsing/TypeInfo";
import { qualifyIndexField } from "../../Indexing/fieldQualification";
import {
  normalizeOrderValue,
  searchIndex,
  type CandidateExecutionContext,
  type VerifiedIndexCandidate,
} from "../../Indexing/query";
import type { DocId } from "../../Indexing/Types";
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
  const program = createQuerySets(service)(typeName, config.criteria);
  const expression = program.expression;
  const compiled = program.indexed;
  const driver = getDriverInternal(service, typeName),
    raw = new Map<DocId, Partial<TypeInfoDataItem>>();
  const items: Partial<TypeInfoDataItem>[] = [];
  const sort = config.sortFields ?? [];
  const verify = async (
    ids: DocId[],
    scope: CandidateExecutionContext,
  ): Promise<VerifiedIndexCandidate[]> => {
    const typed = ids.filter(
      (id) => typeof id === info.fields?.[primary]?.type,
    );
    const records = await readCanonicalBatch(driver, typed, raw, scope);
    const matches = await program.matches(records, scope);
    const verified: VerifiedIndexCandidate[] = [];
    for (const [id, item] of records) {
      if (item[primary] !== id || !matches.has(id)) continue;
      verified.push({
        id,
        order: sort.map((field) => normalizeOrderValue(item[field.field!])),
        onEmit: () =>
          items.push(getCleanItem(service, typeName, item, selected)),
      });
    }
    return verified;
  };
  const source = createCanonicalSource(driver, typeName, primary, raw);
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
      orderBy: resolveIndexOrderBy(service, typeName, sort),
      nativeOrderFields: indexing
        ? Object.entries(getIndexedFieldCapabilities(service, typeName))
            .filter(([, cap]) => cap.range)
            .map(([field, cap]) =>
              qualifyIndexField(typeName, cap.field ?? field),
            )
        : [],
      allItems: source,
      canonicalSource: program.predicateSource,
      verifyCandidates: verify,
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
