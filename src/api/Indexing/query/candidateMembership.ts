import { normalizeIndexText } from "../../../common/TextNormalization";
import type { StructuredDocFieldsRecord } from "../structured/StructuredIndexRecords";
import type { DocId } from "../Types";
import { normalizeOrderValue } from "./ordering";
import {
  IndexQueryError,
  IndexQueryErrorCode,
  type CandidateExecutionContext,
  type IndexBackend,
  type IndexExpression,
  type IndexSearchOptions,
  type VerifiedIndexCandidate,
} from "./Types";

/** Batched exact membership against current index mirrors for direct engine users. */
export const createIndexMembership =
  (
    backend: IndexBackend,
    expression: IndexExpression,
    options: IndexSearchOptions,
  ) =>
  async (
    ids: DocId[],
    execution: CandidateExecutionContext,
  ): Promise<VerifiedIndexCandidate[]> => {
    const fieldsById = new Map<DocId, StructuredDocFieldsRecord>();
    if (backend.values.documents?.getMany) {
      execution.read();
      for (const [id, fields] of await backend.values.documents.getMany(
        ids,
        options.typeName,
      ))
        fieldsById.set(id, fields);
    } else if (backend.values.documents) {
      for (const id of ids) {
        execution.read();
        const fields = await backend.values.documents.get(id, options.typeName);
        if (fields) fieldsById.set(id, fields);
      }
    }
    const matches = async (
      node: IndexExpression,
      id: DocId,
      fields: StructuredDocFieldsRecord,
    ): Promise<boolean> => {
      if ("and" in node) {
        await Promise.resolve();
        for (const child of node.and)
          if (!(await matches(child, id, fields))) return false;
        return true;
      }
      if ("or" in node) {
        await Promise.resolve();
        for (const child of node.or)
          if (await matches(child, id, fields)) return true;
        return false;
      }
      if (node.type === "canonical")
        throw new IndexQueryError(
          IndexQueryErrorCode.UNSUPPORTED_EXPRESSION,
          "Canonical public predicates require a canonical authorized verifier.",
        );
      if (node.type === "all") return true;
      if (node.type === "text") {
        if (!backend.text?.readDocumentIndex)
          throw new IndexQueryError(
            IndexQueryErrorCode.UNSUPPORTED_EXPRESSION,
            "Exact text membership needs a document mirror or canonical verifier.",
          );
        execution.read();
        const value = normalizeIndexText(
          await backend.text.readDocumentIndex(id, node.field),
        );
        const query = normalizeIndexText(node.query);
        switch (node.mode) {
          case "exact":
          case "caseInsensitiveEquals":
            return value === query;
          case "prefix":
            return value.startsWith(query);
          case "lossy":
            return query
              .split(/\s+/)
              .filter(Boolean)
              .every((token) => value.includes(token));
          default:
            return value.includes(query);
        }
      }
      const value = fields[node.field];
      if (node.type === "term")
        return node.mode === "contains"
          ? Array.isArray(value) && value.includes(node.value)
          : !Array.isArray(value) && value === node.value;
      if (value === null || value === undefined || Array.isArray(value))
        return false;
      if (node.type === "between")
        return (
          typeof value === typeof node.lower &&
          value >= node.lower! &&
          value <= node.upper!
        );
      return (
        typeof value === typeof node.value &&
        (node.type === "gte" ? value >= node.value! : value <= node.value!)
      );
    };
    const result: VerifiedIndexCandidate[] = [];
    for (const id of ids) {
      const fields = fieldsById.get(id);
      if (!fields && (!("type" in expression) || expression.type !== "text"))
        continue;
      if (await matches(expression, id, fields ?? {}))
        result.push({
          id,
          order: (options.orderBy ?? []).map((order) =>
            normalizeOrderValue(fields?.[order.field]),
          ),
        });
    }
    return result;
  };
