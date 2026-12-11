import { mapTree } from "../../../common/mapTree";
import type { SearchCriteria } from "../../../common/SearchTypes";
import { validateSearchCriteria } from "../../../common/SearchValidation";
import { stableStringify } from "./Cursor";
import {
  IndexQueryError,
  IndexQueryErrorCode,
  type IndexExpression,
  type IndexSearchDiagnostics,
} from "./Types";
const isBoolean = (
  expression: IndexExpression,
): expression is { and: IndexExpression[] } | { or: IndexExpression[] } =>
  "and" in expression || "or" in expression;
/** Validate every indexed node before source or storage work. */
export const validateExpression = (expression: IndexExpression): void => {
  const active = new Set<IndexExpression>();
  const pending: Array<{ node: IndexExpression; exit?: true }> = [
    { node: expression },
  ];
  const visit = ({ node, exit }: (typeof pending)[number]): void => {
    if (exit) {
      active.delete(node);
      return;
    }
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
    if (active.has(node))
      throw new IndexQueryError(
        IndexQueryErrorCode.UNSUPPORTED_EXPRESSION,
        "Indexed expression is cyclic.",
      );
    if (isBoolean(node)) {
      const children = "and" in node ? node.and : node.or;
      if (!Array.isArray(children) || children.length === 0)
        throw new IndexQueryError(
          IndexQueryErrorCode.UNSUPPORTED_EXPRESSION,
          "Indexed Boolean expressions cannot be empty.",
        );
      active.add(node);
      pending.push({ node, exit: true });
      for (let index = children.length - 1; index >= 0; index--)
        pending.push({ node: children[index] });
      return;
    }
    if (node.type === "canonical") {
      validateSearchCriteria(node.criteria);
      return;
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
  };
  while (pending.length) visit(pending.pop()!);
};

/** Bounded non-sensitive expression shape for server diagnostics. */
export const collectKinds = (
  expression: IndexExpression,
): IndexSearchDiagnostics["expressionKinds"] => {
  const kinds = new Set<IndexSearchDiagnostics["expressionKinds"][number]>();
  const pending = [expression];
  while (pending.length) {
    const node = pending.pop()!;
    if ("and" in node) {
      kinds.add("and");
      for (let index = node.and.length - 1; index >= 0; index--)
        pending.push(node.and[index]);
    } else if ("or" in node) {
      kinds.add("or");
      for (let index = node.or.length - 1; index >= 0; index--)
        pending.push(node.or[index]);
    } else {
      kinds.add(node.type);
    }
  }
  return Array.from(kinds);
};

/** Canonical Boolean identity without exponential expansion or predicate removal. */
export const normalizeQueryExpression = (
  expression: IndexExpression,
): IndexExpression => {
  const ordered = <T>(children: T[]): T[] =>
    children.length < 2
      ? children
      : children
          .map((node) => ({ node, key: stableStringify(node) }))
          .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
          .map(({ node }) => node);
  const criteria = (root: SearchCriteria): SearchCriteria =>
    mapTree(
      root,
      (node) => {
        if ("and" in node) return node.and!;
        if ("or" in node) return node.or!;
        if ("not" in node) return [node.not!];
        const nested =
          "related" in node
            ? node.related.criteria
            : "inQuery" in node
              ? node.inQuery.query.criteria
              : undefined;
        return nested ? [nested] : [];
      },
      (node, children: SearchCriteria[]): SearchCriteria => {
        if ("and" in node) return { and: ordered(children) };
        if ("or" in node) return { or: ordered(children) };
        if ("not" in node) return { not: children[0] };
        if ("related" in node && node.related.criteria)
          return { related: { ...node.related, criteria: children[0] } };
        if ("inQuery" in node && children.length)
          return {
            inQuery: {
              ...node.inQuery,
              query: { ...node.inQuery.query, criteria: children[0] },
            },
          };
        return node;
      },
    );
  return mapTree(
    expression,
    (node) => ("and" in node ? node.and : "or" in node ? node.or : []),
    (node, children: IndexExpression[]): IndexExpression => {
      if ("and" in node) return { and: ordered(children) };
      if ("or" in node) return { or: ordered(children) };
      if (node.type === "canonical")
        return { type: "canonical", criteria: criteria(node.criteria) };
      return node;
    },
  );
};
