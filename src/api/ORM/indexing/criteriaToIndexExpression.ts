/**
 * @packageDocumentation
 *
 * Deterministically compile public semantic criteria into one indexed
 * expression tree. Unsupported capabilities fail explicitly.
 */
import {
  ComparisonOperators,
  type FieldCriterion,
  type SearchCriteria,
} from "../../../common/SearchTypes";
import { validateSearchCriteria } from "../../../common/SearchValidation";
import { TypeInfoORMServiceError } from "../../../common/TypeInfoORM";
import { qualifyIndexField } from "../../Indexing/fieldQualification";
import {
  stableStringify,
  DEFAULT_INDEX_SEARCH_LIMITS,
  IndexQueryError,
  IndexQueryErrorCode,
  type IndexSearchLimits,
  type IndexedFieldCapabilities,
  type IndexExpression,
  type IndexQueryValue,
  type TextMatchMode,
} from "../../Indexing/query";

const unsupported = (criterion: FieldCriterion): never => {
  throw {
    message: TypeInfoORMServiceError.INDEXING_UNSUPPORTED_CRITERIA,
    operator: criterion.operator,
    fieldName: criterion.fieldName,
  };
};

const scalar = (value: unknown, criterion: FieldCriterion): IndexQueryValue => {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  return unsupported(criterion);
};

const textModeFor = (
  operator: ComparisonOperators,
): TextMatchMode | undefined => {
  switch (operator) {
    case ComparisonOperators.LIKE:
    case ComparisonOperators.CASE_INSENSITIVE_CONTAINS:
      return "caseInsensitiveContains";
    case ComparisonOperators.CASE_INSENSITIVE_EQUALS:
      return "caseInsensitiveEquals";
    case ComparisonOperators.TEXT_EXACT:
      return "exact";
    case ComparisonOperators.TEXT_PHRASE:
      return "phrase";
    case ComparisonOperators.STARTS_WITH:
    case ComparisonOperators.TEXT_PREFIX:
      return "prefix";
    case ComparisonOperators.TEXT_LOSSY:
      return "lossy";
    default:
      return undefined;
  }
};

const compileCriterion = (
  typeName: string,
  criterion: FieldCriterion,
  capabilities: Record<string, IndexedFieldCapabilities>,
  limits: Pick<IndexSearchLimits, "maxOrBranches" | "maxLeafCount">,
): IndexExpression => {
  const capability = capabilities[criterion.fieldName];
  if (!capability) {
    return unsupported(criterion);
  }
  const field = qualifyIndexField(
    typeName,
    capability.field ?? criterion.fieldName,
  );
  const operator = criterion.operator ?? ComparisonOperators.EQUALS;
  const textMode = textModeFor(operator);
  if (textMode) {
    if (!capability.text?.[textMode] || typeof criterion.value !== "string") {
      return unsupported(criterion);
    }
    const query = criterion.value.trim();
    if (!query) {
      return unsupported(criterion);
    }
    return { type: "text", field, mode: textMode, query };
  }

  switch (operator) {
    case ComparisonOperators.EQUALS:
      if (capability.collection ? !capability.membership : !capability.exact)
        return unsupported(criterion);
      return {
        type: "term",
        field,
        mode: capability.collection ? "contains" : "eq",
        value: scalar(criterion.value, criterion),
      };
    case ComparisonOperators.CONTAINS:
      if (!capability.membership) return unsupported(criterion);
      return {
        type: "term",
        field,
        mode: "contains",
        value: scalar(criterion.value, criterion),
      };
    case ComparisonOperators.IN: {
      const mode = capability.collection ? "contains" : "eq";
      if (
        (mode === "contains" ? !capability.membership : !capability.exact) ||
        !Array.isArray(criterion.valueOptions)
      ) {
        return unsupported(criterion);
      }
      if (
        criterion.valueOptions.length >
        Math.min(limits.maxOrBranches, limits.maxLeafCount)
      )
        throw new IndexQueryError(
          IndexQueryErrorCode.BUDGET_EXCEEDED,
          "IN options exceed the configured bounded branch/leaf limit.",
        );
      const values = criterion.valueOptions.map((value) =>
        scalar(value, criterion),
      );
      if (!values.length) return unsupported(criterion);
      return {
        or: values.map((value) => ({
          type: "term" as const,
          field,
          mode,
          value,
        })),
      };
    }
    case ComparisonOperators.GREATER_THAN_OR_EQUAL:
    case ComparisonOperators.LESS_THAN_OR_EQUAL:
      if (!capability.range) return unsupported(criterion);
      return {
        type:
          operator === ComparisonOperators.GREATER_THAN_OR_EQUAL
            ? "gte"
            : "lte",
        field,
        value: scalar(criterion.value, criterion),
      };
    case ComparisonOperators.BETWEEN:
      if (
        !capability.range ||
        !Array.isArray(criterion.valueOptions) ||
        criterion.valueOptions.length !== 2
      ) {
        return unsupported(criterion);
      }
      return {
        type: "between",
        field,
        lower: scalar(criterion.valueOptions[0], criterion),
        upper: scalar(criterion.valueOptions[1], criterion),
      };
    default:
      return unsupported(criterion);
  }
};

const normalizedChildren = (children: IndexExpression[]): IndexExpression[] =>
  [...children].sort((left, right) =>
    stableStringify(left).localeCompare(stableStringify(right)),
  );

/**
 * Compile all criteria using the TypeInfo-derived field capability registry.
 */
export const criteriaToIndexExpression = (
  typeName: string,
  criteria: SearchCriteria | undefined,
  capabilities: Record<string, IndexedFieldCapabilities> | undefined,
  limits: Partial<IndexSearchLimits> = {},
): IndexExpression | undefined => {
  if (criteria === undefined) return undefined;
  validateSearchCriteria(criteria, {
    maxDepth: limits.maxExpressionDepth ?? 16,
    maxLeaves: limits.maxLeafCount ?? 64,
    maxOrBranches: limits.maxOrBranches ?? 32,
  });
  const compile = (node: SearchCriteria): IndexExpression => {
    // Negation requires canonical values in the complete authorized universe;
    // approximate index postings can never be complemented.
    if ("related" in node || "inQuery" in node)
      return { type: "canonical", criteria: node };
    if ("not" in node) return { type: "canonical", criteria: node };
    if ("and" in node || "or" in node) {
      const children = normalizedChildren(
        ("and" in node ? node.and! : node.or!).map(compile),
      );
      if (children.length === 1) return children[0];
      return "and" in node ? { and: children } : { or: children };
    }
    return compileCriterion(typeName, node, capabilities ?? {}, {
      ...DEFAULT_INDEX_SEARCH_LIMITS,
      ...limits,
    });
  };
  return compile(criteria);
};
