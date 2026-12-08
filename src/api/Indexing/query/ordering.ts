import { encodeSortableIndexValue } from "../IndexTable";
import { compareDocId } from "../docId";
import {
  IndexQueryError,
  IndexQueryErrorCode,
  type IndexOrderBy,
  type IndexOrderTuple,
  type VerifiedIndexCandidate,
} from "./Types";

/** Canonical scalar normalization; null/missing sort last in either direction. */
export const normalizeOrderValue = (
  value: unknown,
): string | number | boolean | null => {
  if (value === undefined || value === null) return null;
  if (typeof value === "number") {
    if (!Number.isFinite(value))
      throw new IndexQueryError(
        IndexQueryErrorCode.UNSUPPORTED_ORDER,
        "Sort fields must contain finite scalar values.",
      );
    return Object.is(value, -0) ? 0 : value;
  }
  if (typeof value === "string" || typeof value === "boolean") return value;
  throw new IndexQueryError(
    IndexQueryErrorCode.UNSUPPORTED_ORDER,
    "Collection/relationship/object fields cannot supply scalar query ordering.",
  );
};

/** Compare full tuples, then collision-safe typed identity in the first direction. */
export const compareOrderedCandidates = (
  left: VerifiedIndexCandidate,
  right: VerifiedIndexCandidate,
  order: IndexOrderBy[],
): number => {
  for (let index = 0; index < order.length; index++) {
    const a = normalizeOrderValue(left.order[index]),
      b = normalizeOrderValue(right.order[index]);
    if (a === null && b !== null) return 1;
    if (b === null && a !== null) return -1;
    if (a === b) continue;
    const keyA =
      typeof a === "boolean" ? `b#${a ? 1 : 0}` : encodeSortableIndexValue(a!);
    const keyB =
      typeof b === "boolean" ? `b#${b ? 1 : 0}` : encodeSortableIndexValue(b!);
    const result = keyA < keyB ? -1 : 1;
    return order[index].reverse ? -result : result;
  }
  return compareDocId(left.id, right.id) * (order[0]?.reverse ? -1 : 1);
};

/** Equality of canonical and physical tuple evidence, including missing normalization. */
export const sameOrderTuple = (
  left: IndexOrderTuple,
  right: IndexOrderTuple,
): boolean =>
  left.length === right.length &&
  left.every(
    (value, index) =>
      normalizeOrderValue(value) === normalizeOrderValue(right[index]),
  );
