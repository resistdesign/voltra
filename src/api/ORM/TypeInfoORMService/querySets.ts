/** Request-local typed semijoins compiled into the existing set planner. */
import type { SearchCriteria } from "../../../common/SearchTypes";
import { ComparisonOperators } from "../../../common/SearchTypes";
import { doesTypeInfoDataItemMatchSearchCriteria } from "../../../common/SearchUtils";
import type { TypeInfoDataItem } from "../../../common/TypeParsing/TypeInfo";
import type { DocId } from "../../Indexing/Types";
import type {
  CandidateSource,
  CandidateExecutionBudget,
  IndexExpression,
} from "../../Indexing/query/Types";
import { compareDocId } from "../../Indexing/docId";
import { stableStringify } from "../../Indexing/query/Cursor";
import { buildCandidateDomain } from "../../Indexing/query/planSetExecution";
import { leafSource } from "../../Indexing/query/candidateSources";
import { criteriaToIndexExpression } from "../indexing/criteriaToIndexExpression";
import {
  canonicalQueryBackend,
  createCanonicalSource,
  readCanonicalBatch,
} from "./canonicalQueries";
import { getDriverInternal } from "./driverUtils";
import { createQueryRelationshipSource } from "./queryRelationships";
import { resolveQueryRelationship } from "./queryValidation";
import { getTypeInfo, getIndexedFieldCapabilities } from "./typeInfoUtils";
import type { ORMServiceContext } from "./ServiceContext";

type Records = Map<DocId, Partial<TypeInfoDataItem>>;
type QuerySet = {
  expression: IndexExpression;
  indexed: boolean;
  matches(
    records: Records,
    budget: CandidateExecutionBudget,
  ): Promise<Set<DocId>>;
  contains(
    ids: DocId[],
    budget: CandidateExecutionBudget,
  ): Promise<Array<{ id: DocId; order: [] }>>;
  predicateSource(node: SearchCriteria): Promise<CandidateSource>;
  domain(budget: CandidateExecutionBudget): Promise<CandidateSource>;
};

/** Build one graph of bounded per-type membership programs, discarded after the request. */
export const createQuerySets = (service: ORMServiceContext) => {
  const indexing = service.config.indexing,
    backend = indexing?.backend ?? canonicalQueryBackend();
  const programs = new Map<string, ReturnType<typeof create>>();
  const create = (type: string, criteria?: SearchCriteria): QuerySet => {
    const info = getTypeInfo(service, type),
      primary = String(info.primaryField),
      driver = getDriverInternal(service, type);
    const raw: Records = new Map();
    const canonical = createCanonicalSource(driver, type, primary, raw);
    let indexed = !!indexing;
    const compile = (node?: SearchCriteria): IndexExpression => {
      if (!node) return { type: "all" };
      if (
        "operator" in node &&
        node.fieldName === primary &&
        node.operator === ComparisonOperators.EQUALS
      )
        return { type: "canonical", criteria: node };
      if ("and" in node) return { and: node.and!.map(compile) };
      if ("or" in node) return { or: node.or!.map(compile) };
      if ("not" in node || "related" in node || "inQuery" in node || !indexing)
        return { type: "canonical", criteria: node };
      try {
        return criteriaToIndexExpression(
          type,
          node,
          getIndexedFieldCapabilities(service, type),
          indexing.limits,
        )!;
      } catch (error: any) {
        if (
          error?.message !== "INDEXING_UNSUPPORTED_CRITERIA" ||
          !indexing.allowFullScanFallback
        )
          throw error;
        indexed = false;
        return { type: "canonical", criteria: node };
      }
    };
    const options = {
      typeName: type,
      identityIndex: !!indexing?.backend.valueWriter,
      allItems: canonical,
      canonicalSource: async (node: SearchCriteria) => predicateSource(node),
    };
    const universe = (budget: CandidateExecutionBudget) =>
      leafSource(backend, { type: "all" }, options, budget);
    const contains = async (ids: DocId[], budget: CandidateExecutionBudget) => {
      const typed = ids.filter(
        (id) => typeof id === info.fields?.[primary]?.type,
      );
      const records = await readCanonicalBatch(driver, typed, raw, budget);
      const allowed = await matches(records, budget);
      return ids
        .filter((id) => records.get(id)?.[primary] === id && allowed.has(id))
        .map((id) => ({ id, order: [] as [] }));
    };
    const exists = async (
      source: CandidateSource,
      member: QuerySet,
      budget: CandidateExecutionBudget,
    ) => {
      let cursor: string | undefined;
      do {
        const page = await source.read(
          { limit: budget.limits.sourcePageSize, cursor },
          budget,
        );
        if (
          (
            await member.contains(
              page.candidates.map((c) => c.id),
              budget,
            )
          ).length
        )
          return true;
        if (page.cursor && page.cursor === cursor)
          throw new Error("QUERY_NON_ADVANCING_SOURCE");
        cursor = page.cursor;
      } while (cursor);
      return false;
    };
    const evaluate = async (
      node: SearchCriteria | undefined,
      records: Records,
      budget: CandidateExecutionBudget,
    ): Promise<Set<DocId>> => {
      if (!node) return new Set(records.keys());
      if ("and" in node || "or" in node) {
        const conjunction = "and" in node;
        let result = conjunction ? new Set(records.keys()) : new Set<DocId>();
        for (const child of conjunction ? node.and! : node.or!) {
          const values = await evaluate(child, records, budget);
          result = conjunction
            ? new Set([...result].filter((id) => values.has(id)))
            : new Set([...result, ...values]);
        }
        return result;
      }
      if ("not" in node) {
        const excluded = await evaluate(node.not!, records, budget);
        return new Set([...records.keys()].filter((id) => !excluded.has(id)));
      }
      const result = new Set<DocId>();
      if ("related" in node) {
        const relation = node.related,
          definition = resolveQueryRelationship(service, type, relation);
        if (relation.item !== undefined) {
          const source = createQueryRelationshipSource(
            service,
            definition.memberType,
            {
              ...relation,
              item: undefined,
              direction: relation.direction === "out" ? "in" : "out",
            },
            relation.item,
          );
          const members = await source.contains!([...records.keys()], budget);
          return new Set(members.map((member) => member.id));
        }
        const member = get(definition.memberType, relation.criteria);
        for (const id of records.keys()) {
          const source = createQueryRelationshipSource(
            service,
            type,
            relation,
            id,
          );
          if (await exists(source, member, budget)) result.add(id);
        }
      } else if ("inQuery" in node) {
        const { fieldName, query } = node.inQuery;
        const found = new Map<unknown, boolean>();
        for (const [id, item] of records) {
          const value = item[fieldName];
          if (value === undefined || value === null) continue;
          if (!found.has(value)) {
            const criterion: SearchCriteria = {
              fieldName: query.select,
              operator: ComparisonOperators.EQUALS,
              value,
            };
            const member = create(
              query.typeName,
              query.criteria ? { and: [query.criteria, criterion] } : criterion,
            );
            found.set(
              value,
              await exists(await member.domain(budget), member, budget),
            );
          }
          if (found.get(value)) result.add(id);
        }
      } else
        for (const [id, item] of records)
          if (
            doesTypeInfoDataItemMatchSearchCriteria(
              node,
              item as TypeInfoDataItem,
              type,
              service.config.typeInfoMap,
            )
          )
            result.add(id);
      return result;
    };
    const matches = (records: Records, budget: CandidateExecutionBudget) =>
      evaluate(criteria, records, budget);
    const predicateSource = async (
      node: SearchCriteria,
    ): Promise<CandidateSource> => {
      if (
        "operator" in node &&
        node.fieldName === primary &&
        node.operator === ComparisonOperators.EQUALS
      ) {
        const id = node.value as DocId;
        return {
          key: stableStringify(["primary", type, id]),
          kind: "term",
          ordering: [],
          read: async (paging, budget) => {
            budget.examine(1);
            return {
              candidates:
                paging.cursor ||
                (paging.after && compareDocId(id, paging.after.id) <= 0)
                  ? []
                  : [{ id }],
            };
          },
        };
      }
      // A known opposite endpoint is a selective native source in the reverse direction.
      if ("related" in node && node.related.item !== undefined) {
        const definition = resolveQueryRelationship(
          service,
          type,
          node.related,
        );
        return createQueryRelationshipSource(
          service,
          definition.memberType,
          {
            ...node.related,
            direction: node.related.direction === "out" ? "in" : "out",
            item: undefined,
          },
          node.related.item,
        );
      }
      if ("related" in node && node.related.criteria) {
        const relation = node.related,
          definition = resolveQueryRelationship(service, type, relation);
        const member = get(definition.memberType, relation.criteria);
        let upstream: CandidateSource | undefined,
          upstreamCursor: string | undefined;
        let upstreamDone = false,
          anchors: DocId[] = [],
          downstream: CandidateSource | undefined;
        let downstreamCursor: string | undefined,
          revision = 0;
        return {
          key: stableStringify(["relationshipSemijoin", type, node]),
          kind: "boolean",
          // Expansion can duplicate roots and has no global root order. The
          // existing planner bounds exact sorting or chooses a root order source.
          read: async (paging, budget) => {
            if (!paging.cursor) {
              upstream = await member.domain(budget);
              upstreamCursor = undefined;
              upstreamDone = false;
              anchors = [];
              downstream = undefined;
              downstreamCursor = undefined;
            } else if (paging.cursor !== `semijoin-read-${revision}`)
              throw new Error("Invalid request-local semijoin receipt");
            const receipt = () => `semijoin-read-${++revision}`;
            if (!anchors.length && !upstreamDone) {
              const page = await upstream!.read(
                { limit: budget.limits.sourcePageSize, cursor: upstreamCursor },
                budget,
              );
              if (page.cursor && page.cursor === upstreamCursor)
                throw new Error("QUERY_NON_ADVANCING_SOURCE");
              upstreamCursor = page.cursor;
              upstreamDone = !page.cursor;
              anchors = (
                await member.contains(
                  page.candidates.map((c) => c.id),
                  budget,
                )
              ).map((c) => c.id);
            }
            if (!anchors.length)
              return {
                candidates: [],
                cursor: upstreamDone ? undefined : receipt(),
              };
            downstream ??= createQueryRelationshipSource(
              service,
              definition.memberType,
              {
                ...relation,
                criteria: undefined,
                direction: relation.direction === "out" ? "in" : "out",
              },
              anchors[0],
            );
            const page = await downstream.read(
              { limit: paging.limit, cursor: downstreamCursor },
              budget,
            );
            if (page.cursor && page.cursor === downstreamCursor)
              throw new Error("QUERY_NON_ADVANCING_SOURCE");
            downstreamCursor = page.cursor;
            if (!page.cursor) {
              anchors.shift();
              downstream = undefined;
              downstreamCursor = undefined;
            }
            return {
              candidates: page.candidates,
              cursor: anchors.length || !upstreamDone ? receipt() : undefined,
            };
          },
        };
      }
      const crossType = (criterion: SearchCriteria): boolean => {
        if ("related" in criterion || "inQuery" in criterion) return true;
        if ("and" in criterion) return criterion.and!.some(crossType);
        if ("or" in criterion) return criterion.or!.some(crossType);
        return "not" in criterion && crossType(criterion.not!);
      };
      // Preserve the existing bounded canonical fallback for local predicates
      // without indexes, including sparse domains requiring compound exact sort.
      if (!indexing && !crossType(node))
        return {
          ...canonical,
          read: async (paging, budget) => {
            const page = await canonical.read(paging, budget);
            const records = await readCanonicalBatch(
              driver,
              page.candidates.map((c) => c.id),
              raw,
              budget,
            );
            const allowed = await evaluate(node, records, budget);
            return {
              candidates: page.candidates.filter((c) => allowed.has(c.id)),
              cursor: page.cursor,
            };
          },
        };
      // A broad predicate must expose the native universe unfiltered. Filtering
      // during planning probes could rescan the collection looking for sparse
      // matches; the shared canonical verifier applies the full semijoin instead.
      return {
        key: stableStringify(["semijoin", type, node]),
        kind: "all",
        ordering: options.identityIndex
          ? backend.values.supportsSeek
            ? []
            : undefined
          : canonical.ordering,
        read: async (paging, budget) =>
          (await universe(budget)).read(paging, budget),
      };
    };
    const expression = compile(criteria);
    return {
      expression,
      indexed,
      matches,
      contains,
      predicateSource,
      domain: (budget: CandidateExecutionBudget) =>
        buildCandidateDomain(backend, expression, options, budget),
    };
  };
  const get = (
    type: string,
    criteria?: SearchCriteria,
  ): ReturnType<typeof create> => {
    const key = stableStringify([type, criteria]);
    let program = programs.get(key);
    if (!program) {
      program = create(type, criteria);
      programs.set(key, program);
    }
    return program;
  };
  return get;
};
