import {
  ComparisonOperators,
  type SearchCriteria,
} from "../../../common/SearchTypes";
import { validateSearchCriteria } from "../../../common/SearchValidation";
import { stableStringify } from "./Cursor";
import {
  IndexQueryError,
  IndexQueryErrorCode,
  type IndexExpression,
  type IndexSearchDiagnostics,
  type IndexSearchLimits,
  type IndexTextExpression,
} from "./Types";
const isBoolean = (
  expression: IndexExpression,
): expression is { and: IndexExpression[] } | { or: IndexExpression[] } =>
  "and" in expression || "or" in expression;
const isText = (
  expression: IndexExpression,
): expression is IndexTextExpression =>
  "type" in expression && expression.type === "text";
/** Validate every indexed node and limit before source or storage work. */
export const validateExpression = (
  expression: IndexExpression,
  limits: IndexSearchLimits,
): void => {
  let leaves = 0;
  let orBranches = 0;
  const visit = (node: IndexExpression, depth: number): void => {
    if (!node || typeof node !== "object" || Array.isArray(node))
      throw new IndexQueryError(
        IndexQueryErrorCode.UNSUPPORTED_EXPRESSION,
        "Indexed expressions must be objects.",
      );
    const shapes = ["and", "or", "type"].filter((key) => key in node);
    if (shapes.length !== 1)
      throw new IndexQueryError(
        IndexQueryErrorCode.UNSUPPORTED_EXPRESSION,
        "An indexed expression must have one discriminant.",
      );
    if (depth > limits.maxExpressionDepth) {
      throw new IndexQueryError(
        IndexQueryErrorCode.BUDGET_EXCEEDED,
        "Indexed query exceeds the maximum expression depth.",
      );
    }
    if (isBoolean(node)) {
      const children = "and" in node ? node.and : node.or;
      if (!Array.isArray(children) || children.length === 0) {
        throw new IndexQueryError(
          IndexQueryErrorCode.UNSUPPORTED_EXPRESSION,
          "Indexed Boolean expressions cannot be empty.",
        );
      }
      if ("or" in node) {
        orBranches += children.length;
      }
      if (
        orBranches > limits.maxOrBranches ||
        children.length > limits.maxLeafCount
      )
        throw new IndexQueryError(
          IndexQueryErrorCode.BUDGET_EXCEEDED,
          "Boolean expression exceeds its branch/leaf budget.",
        );
      children.forEach((child) => visit(child, depth + 1));
      return;
    }
    if ("type" in node && node.type === "canonical") {
      const criteriaLeaves = validateSearchCriteria(node.criteria, {
        maxDepth: limits.maxExpressionDepth - depth + 1,
        maxLeaves: limits.maxLeafCount,
        maxOrBranches: limits.maxOrBranches,
      });
      const countBranches = (criteria: SearchCriteria): void => {
        if ("not" in criteria) countBranches(criteria.not!);
        else if ("and" in criteria) criteria.and!.forEach(countBranches);
        else if ("or" in criteria) {
          orBranches += criteria.or!.length;
          criteria.or!.forEach(countBranches);
        }
      };
      countBranches(node.criteria);
      for (const leaf of criteriaLeaves) {
        if (
          [
            ComparisonOperators.LIKE,
            ComparisonOperators.CASE_INSENSITIVE_CONTAINS,
            ComparisonOperators.CASE_INSENSITIVE_EQUALS,
            ComparisonOperators.TEXT_EXACT,
            ComparisonOperators.TEXT_PHRASE,
            ComparisonOperators.TEXT_PREFIX,
            ComparisonOperators.TEXT_LOSSY,
            ComparisonOperators.STARTS_WITH,
          ].includes(leaf.operator) &&
          typeof leaf.value === "string" &&
          leaf.value.split(/\s+/).filter(Boolean).length > limits.maxTextTokens
        ) {
          throw new IndexQueryError(
            IndexQueryErrorCode.BUDGET_EXCEEDED,
            "Canonical text query exceeds its token budget.",
          );
        }
      }
      leaves += criteriaLeaves.length;
      return;
    }
    if (
      isText(node) &&
      typeof node.query === "string" &&
      node.query.split(/\s+/).filter(Boolean).length > limits.maxTextTokens
    ) {
      throw new IndexQueryError(
        IndexQueryErrorCode.BUDGET_EXCEEDED,
        "Indexed text query exceeds the configured token budget.",
      );
    }
    if (!isBoolean(node)) {
      if (!["all", "term", "between", "gte", "lte", "text"].includes(node.type))
        throw new IndexQueryError(
          IndexQueryErrorCode.UNSUPPORTED_EXPRESSION,
          "Unknown indexed expression operator.",
        );
      if (
        node.type !== "all" &&
        (!("field" in node) || typeof node.field !== "string" || !node.field)
      )
        throw new IndexQueryError(
          IndexQueryErrorCode.UNSUPPORTED_EXPRESSION,
          "Indexed field names must be nonempty strings.",
        );
      if (
        node.type === "text" &&
        (typeof node.query !== "string" || !node.query.trim())
      )
        throw new IndexQueryError(
          IndexQueryErrorCode.UNSUPPORTED_EXPRESSION,
          "Text queries must contain searchable text.",
        );
    }
    const scalar = (value: unknown): boolean =>
      value === null ||
      typeof value === "string" ||
      typeof value === "boolean" ||
      (typeof value === "number" && Number.isFinite(value));
    if (
      node.type === "term" &&
      (!["eq", "contains"].includes(node.mode) || !scalar(node.value))
    )
      throw new IndexQueryError(
        IndexQueryErrorCode.UNSUPPORTED_EXPRESSION,
        "Invalid term operands.",
      );
    if (
      node.type === "between" &&
      (!scalar(node.lower) ||
        !scalar(node.upper) ||
        node.lower === null ||
        node.upper === null ||
        typeof node.lower !== typeof node.upper ||
        node.lower > node.upper)
    )
      throw new IndexQueryError(
        IndexQueryErrorCode.UNSUPPORTED_EXPRESSION,
        "Invalid inclusive range operands.",
      );
    if (
      (node.type === "gte" || node.type === "lte") &&
      (!scalar(node.value) || node.value === null)
    )
      throw new IndexQueryError(
        IndexQueryErrorCode.UNSUPPORTED_EXPRESSION,
        "Invalid range operand.",
      );
    if (
      node.type === "text" &&
      ![
        "caseInsensitiveEquals",
        "caseInsensitiveContains",
        "exact",
        "phrase",
        "prefix",
        "lossy",
      ].includes(node.mode)
    )
      throw new IndexQueryError(
        IndexQueryErrorCode.UNSUPPORTED_EXPRESSION,
        "Invalid text match mode.",
      );
    leaves += 1;
    if (leaves > limits.maxLeafCount)
      throw new IndexQueryError(
        IndexQueryErrorCode.BUDGET_EXCEEDED,
        "Expression exceeds its leaf budget.",
      );
  };
  visit(expression, 1);
  if (leaves > limits.maxLeafCount || orBranches > limits.maxOrBranches) {
    throw new IndexQueryError(
      IndexQueryErrorCode.BUDGET_EXCEEDED,
      "Indexed query exceeds its configured expression budget.",
    );
  }
};

/** Bounded non-sensitive expression shape for server diagnostics. */
export const collectKinds = (
  expression: IndexExpression,
): IndexSearchDiagnostics["expressionKinds"] => {
  const kinds = new Set<IndexSearchDiagnostics["expressionKinds"][number]>();
  const visit = (node: IndexExpression): void => {
    if ("and" in node) {
      kinds.add("and");
      node.and.forEach(visit);
    } else if ("or" in node) {
      kinds.add("or");
      node.or.forEach(visit);
    } else {
      kinds.add(node.type);
    }
  };
  visit(expression);
  return Array.from(kinds);
};

/** Canonical Boolean identity without exponential expansion or predicate removal. */
export const normalizeQueryExpression = (
  expression: IndexExpression,
): IndexExpression => {
  const ordered = <T>(children: T[]): T[] =>
    children.sort((a, b) =>
      stableStringify(a) < stableStringify(b)
        ? -1
        : stableStringify(a) > stableStringify(b)
          ? 1
          : 0,
    );
  const criteria = (node: SearchCriteria): SearchCriteria => {
    if ("and" in node) return { and: ordered(node.and!.map(criteria)) };
    if ("or" in node) return { or: ordered(node.or!.map(criteria)) };
    if ("not" in node) return { not: criteria(node.not!) };
    if ("related" in node && node.related.criteria)
      return {
        related: { ...node.related, criteria: criteria(node.related.criteria) },
      };
    if ("inQuery" in node && node.inQuery.query.criteria)
      return {
        inQuery: {
          ...node.inQuery,
          query: {
            ...node.inQuery.query,
            criteria: criteria(node.inQuery.query.criteria),
          },
        },
      };
    return node;
  };
  if ("and" in expression)
    return { and: ordered(expression.and.map(normalizeQueryExpression)) };
  if ("or" in expression)
    return { or: ordered(expression.or.map(normalizeQueryExpression)) };
  if (expression.type === "canonical")
    return { type: "canonical", criteria: criteria(expression.criteria) };
  return expression;
};
