/** ORM queries adapt canonical access and driver primitives to one set planner. */
import type {
  ListItemsConfig,
  ListItemsResults,
} from "../../../common/SearchTypes";
import { doesTypeInfoDataItemMatchSearchCriteria } from "../../../common/SearchUtils";
import {
  validateSearchCriteria,
  validateSearchFields,
} from "../../../common/SearchValidation";
import type { TypeInfoORMContext } from "../../../common/TypeInfoORM";
import {
  TypeOperation,
  type TypeInfoDataItem,
} from "../../../common/TypeParsing/TypeInfo";
import { qualifyIndexField } from "../../Indexing/fieldQualification";
import {
  DEFAULT_INDEX_SEARCH_LIMITS,
  normalizeOrderValue,
  QueryExecutionBudget,
  sameOrderTuple,
  searchIndex,
  type CandidateExecutionBudget,
  type IndexExpression,
  type VerifiedIndexCandidate,
} from "../../Indexing/query";
import type { DocId } from "../../Indexing/Types";
import { criteriaToIndexExpression } from "../indexing/criteriaToIndexExpression";
import { getItemDACValidation } from "./access";
import {
  canonicalQueryBackend,
  createCanonicalSource,
  readCanonicalBatch,
} from "./canonicalQueries";
import { getDriverInternal } from "./driverUtils";
import { buildIndexWriteContext } from "./indexFields";
import { getCleanItem, getCleanSelectedFields } from "./itemUtils";
import { emitListRoutingDecision } from "./observability";
import {
  hasSafeQueryOrder,
  hasUniversalQueryRead,
  validateQueryAccess,
} from "./queryAccess";
import type { ORMServiceContext } from "./ServiceContext";
import {
  getIndexedFieldCapabilities,
  getTypeInfo,
  resolveIndexOrderBy,
} from "./typeInfoUtils";
import { validateReadOperation } from "./validation";

/** List globally ordered visible matches using a shared incremental set plan. */
export const list = async (
  service: ORMServiceContext,
  typeName: string,
  config: ListItemsConfig,
  selectedFields?: (keyof TypeInfoDataItem)[],
  context?: TypeInfoORMContext,
): Promise<ListItemsResults<Partial<TypeInfoDataItem>>> => {
  const limits = {
    ...DEFAULT_INDEX_SEARCH_LIMITS,
    ...service.config.indexing?.limits,
  };
  const budget = new QueryExecutionBudget(limits);
  // Authorization dependencies and inherited roles are refreshed on each page,
  // then resolved consistently within that bounded request.
  const roleCache = new Map<
    string,
    Promise<import("../../DataAccessControl").DACRole>
  >();
  if (service.config.useDAC) {
    const original = service.config.dacConfig;
    service = {
      ...service,
      dacRoleCache: {},
      config: {
        ...service.config,
        dacConfig: {
          ...original,
          getDACRoleById: (id) => {
            let role = roleCache.get(id);
            if (!role) {
              budget.read();
              role = original
                .getDACRoleById(id)
                .then((value) => structuredClone(value));
              roleCache.set(id, role);
            }
            return role;
          },
          getOwnerPrefix: original.getOwnerPrefix
            ? async (type, id) => {
                budget.read();
                return original.getOwnerPrefix!(type, id);
              }
            : undefined,
        },
      },
    };
  } else service = { ...service, dacRoleCache: {} };
  await validateQueryAccess(service, typeName, config, selectedFields, context);
  const cleanSelectedFields = getCleanSelectedFields(
    service,
    typeName,
    selectedFields,
  );
  validateReadOperation(service, typeName, cleanSelectedFields);
  const info = getTypeInfo(service, typeName);
  const primary = String(info.primaryField);
  const leaves = config.criteria ? validateSearchCriteria(config.criteria) : [];
  const validation = validateSearchFields(
    typeName,
    service.config.typeInfoMap,
    leaves,
    true,
  );
  if (!validation.valid) throw validation;
  const indexing = service.config.indexing;
  let expression: IndexExpression = { type: "all" };
  const unrestrictedRead = await hasUniversalQueryRead(
    service,
    typeName,
    context,
    [
      ...new Set([
        primary,
        ...leaves.map((leaf) => leaf.fieldName),
        ...(config.sortFields ?? []).map((sort) => sort.field!),
      ]),
    ],
  );
  const orderSafe = await hasSafeQueryOrder(
    service,
    typeName,
    [primary, ...(config.sortFields ?? []).map((sort) => sort.field!)],
    context,
  );
  let indexed = !!indexing?.backend && unrestrictedRead;
  if (config.criteria) {
    if (indexed) {
      try {
        expression = criteriaToIndexExpression(
          typeName,
          config.criteria,
          getIndexedFieldCapabilities(service, typeName),
          indexing?.limits,
        )!;
      } catch (error: any) {
        if (
          error?.message !== "INDEXING_UNSUPPORTED_CRITERIA" ||
          !indexing?.allowFullScanFallback
        )
          throw error;
        indexed = false;
        expression = { type: "canonical", criteria: config.criteria };
      }
    } else expression = { type: "canonical", criteria: config.criteria };
  }
  const driver = getDriverInternal(service, typeName);
  const rawCache = new Map<DocId, Partial<TypeInfoDataItem>>();
  const cleanCache = new Map<DocId, Partial<TypeInfoDataItem>>();
  const output: Partial<TypeInfoDataItem>[] = [];
  const sort = config.sortFields ?? [];
  const requiredFields = new Set([
    primary,
    ...leaves.map((leaf) => leaf.fieldName),
    ...sort.map((field) => field.field!),
  ]);

  const verifiedCache = new Map<DocId, VerifiedIndexCandidate>();
  const verifyCanonical = async (
    ids: DocId[],
    budget: CandidateExecutionBudget,
  ): Promise<VerifiedIndexCandidate[]> => {
    const records = await readCanonicalBatch(driver, ids, rawCache, budget);
    const verified: VerifiedIndexCandidate[] = [];
    for (const id of ids) {
      const item = records.get(id);
      if (!item) continue;
      const access = await getItemDACValidation(
        service,
        item,
        typeName,
        TypeOperation.READ,
        context,
      );
      if (!access.allowed || access.denied) continue;
      if (
        service.config.useDAC &&
        [...requiredFields].some(
          (field) =>
            !access.fieldsResources?.[field]?.allowed ||
            access.fieldsResources[field].denied,
        )
      )
        continue;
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
      cleanCache.set(
        id,
        getCleanItem(
          service,
          typeName,
          item,
          service.config.useDAC ? access.fieldsResources : undefined,
          cleanSelectedFields,
        ),
      );
      while (
        cleanCache.size >
        Math.max(limits.maxSortCandidates, config.itemsPerPage ?? 10) +
          limits.sourcePageSize
      ) {
        const oldest = cleanCache.keys().next().value;
        if (oldest !== undefined) cleanCache.delete(oldest);
      }
      verified.push({
        id,
        order: sort.map((field) => normalizeOrderValue(item[field.field!])),
      });
    }
    return verified;
  };
  const verifyCandidates = async (
    ids: DocId[],
    scope: CandidateExecutionBudget,
  ): Promise<VerifiedIndexCandidate[]> => {
    const missing = ids.filter((id) => !verifiedCache.has(id));
    if (missing.length)
      for (const candidate of await verifyCanonical(missing, scope))
        verifiedCache.set(candidate.id, candidate);
    const cap =
      Math.max(limits.maxSortCandidates, config.itemsPerPage ?? 10) +
      limits.sourcePageSize;
    while (verifiedCache.size > cap) {
      const oldest = verifiedCache.keys().next().value;
      if (oldest !== undefined) verifiedCache.delete(oldest);
    }
    return ids.flatMap((id) => {
      const candidate = verifiedCache.get(id);
      return candidate ? [candidate] : [];
    });
  };
  const rawSource = createCanonicalSource(driver, typeName, primary, rawCache);
  // Canonical domains count eligible matches, not an eager raw corpus. Raw
  // traversal still consumes the shared budget, even for sparse scan matches.
  const allItems = {
    ...rawSource,
    read: async (
      paging: Parameters<typeof rawSource.read>[0],
      scope: CandidateExecutionBudget,
    ) => {
      const page = await rawSource.read(paging, scope);
      const visible = await verifyCandidates(
        page.candidates.map((candidate) => candidate.id),
        scope,
      );
      return {
        candidates: visible.map((candidate) => ({
          id: candidate.id,
          order: candidate.order,
        })),
        cursor: page.cursor,
      };
    },
  };
  const result = await searchIndex(
    indexing?.backend && (indexed || orderSafe)
      ? indexing.backend
      : canonicalQueryBackend(),
    expression,
    {
      typeName,
      logicalQuery: {
        criteria: config.criteria,
        sortFields: config.sortFields,
      },
      limit: config.itemsPerPage,
      cursor: config.cursor,
      budget,
      orderBy: resolveIndexOrderBy(service, typeName, sort),
      nativeOrderFields:
        indexed || orderSafe
          ? Object.entries(getIndexedFieldCapabilities(service, typeName))
              .filter(([, capability]) => capability.range)
              .map(([field, capability]) =>
                qualifyIndexField(typeName, capability.field ?? field),
              )
          : [],
      allItems,
      verifyCandidates,
      onEmit: ({ id }) => {
        const item = cleanCache.get(id);
        if (!item)
          throw new Error(
            "Canonical query response cache lost an emitted record.",
          );
        output.push(item);
        cleanCache.delete(id);
      },
      occupancyFields: indexed
        ? buildIndexWriteContext(service, typeName).occupancyFields
        : undefined,
      tokenizer: indexing?.tokenizer,
      limits: indexing?.limits,
      // Boundary metadata contains only public request context; authorization is
      // checked against current canonical records, never asserted client scope.
      validateBoundary: async (boundary, scope) => {
        const candidates = await verifyCanonical([boundary.id], scope);
        return candidates.some(
          (candidate) =>
            candidate.id === boundary.id &&
            sameOrderTuple(candidate.order, boundary.order),
        );
      },
    },
  );
  emitListRoutingDecision(
    service,
    typeName,
    indexed && config.criteria
      ? "indexed"
      : config.criteria || service.config.useDAC
        ? "fullScanCompare"
        : "canonicalDriverList",
    indexed && config.criteria
      ? "indexedExpression"
      : config.criteria
        ? "criteriaWithoutIndexedPath"
        : "noCriteria",
    leaves.length,
    result.diagnostics,
  );
  return { items: output, cursor: result.cursor };
};
