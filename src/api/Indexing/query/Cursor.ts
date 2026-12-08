import {
  IndexQueryError,
  IndexQueryErrorCode,
  type IndexSearchLimits,
  type VerifiedIndexCandidate,
} from "./Types";

/** Alpha cutover: only a disclosable logical position, never suspended execution. */
export const INDEX_SEARCH_CURSOR_VERSION = 3;
/** Untrusted public boundary. Query identity detects mistakes, never grants access. */
export type IndexSearchCursorEnvelope = {
  version: 3;
  query: string;
  after: VerifiedIndexCandidate;
};

/** Deterministic JSON serialization used for expression and plan identity. */
export const stableStringify = (value: unknown): string => {
  if (Array.isArray(value)) {
    return `[${value.map((child) => (child === undefined || typeof child === "function" || typeof child === "symbol" ? "null" : stableStringify(child))).join(",")}]`;
  }
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(
        ([, child]) =>
          child !== undefined &&
          typeof child !== "function" &&
          typeof child !== "symbol",
      )
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, child]) => `${JSON.stringify(key)}:${stableStringify(child)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
};

/** Small unsigned mismatch identifier; never a security or authority check. */
export const fingerprintIndexQuery = (value: unknown): string => {
  const input = stableStringify(value);
  let hash = 0x811c9dc5;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
};

const invalid = (): never => {
  throw new IndexQueryError(
    IndexQueryErrorCode.INVALID_CURSOR,
    "Invalid query position.",
  );
};
const exactKeys = (
  value: unknown,
  keys: string[],
): value is Record<string, unknown> =>
  !!value &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.keys(value).length === keys.length &&
  keys.every((key) => Object.hasOwn(value, key));
const scalar = (value: unknown): boolean =>
  value === null ||
  typeof value === "boolean" ||
  (typeof value === "string" && value.length <= 1024) ||
  (typeof value === "number" &&
    Number.isFinite(value) &&
    !Object.is(value, -0));

/** Encode only the last emitted authorized tuple and typed identity. */
export const encodeIndexSearchCursor = (
  cursor: IndexSearchCursorEnvelope,
  limits: IndexSearchLimits,
): string => {
  const token = JSON.stringify(cursor);
  if (new TextEncoder().encode(token).length > limits.maxCursorBytes)
    throw new IndexQueryError(
      IndexQueryErrorCode.BUDGET_EXCEEDED,
      "Query position exceeds maxCursorBytes.",
    );
  decodeIndexSearchCursor(
    token,
    limits,
    cursor.query,
    cursor.after.order.length,
  );
  return token;
};
/** Strictly validate every public field before it can influence traversal. */
export const decodeIndexSearchCursor = (
  token: string | undefined,
  limits: IndexSearchLimits,
  query: string,
  arity: number,
): IndexSearchCursorEnvelope | undefined => {
  if (token === undefined) return undefined;
  if (
    typeof token !== "string" ||
    !token ||
    token.length > limits.maxCursorBytes ||
    new TextEncoder().encode(token).length > limits.maxCursorBytes
  )
    return invalid();
  let value: unknown;
  try {
    value = JSON.parse(token);
  } catch {
    return invalid();
  }
  if (
    !exactKeys(value, ["version", "query", "after"]) ||
    value.version !== 3 ||
    typeof value.query !== "string" ||
    !/^[a-z0-9]{1,16}$/.test(value.query) ||
    !exactKeys(value.after, ["id", "order"])
  )
    return invalid();
  const { id, order } = value.after;
  if (
    !(
      (typeof id === "string" && id.length > 0 && id.length <= 1024) ||
      (typeof id === "number" && Number.isFinite(id) && !Object.is(id, -0))
    ) ||
    !Array.isArray(order) ||
    order.length !== arity ||
    !order.every(scalar)
  )
    return invalid();
  if (value.query !== query)
    throw new IndexQueryError(
      IndexQueryErrorCode.STALE_CURSOR,
      "Position does not match query, type or ordering.",
    );
  return value as IndexSearchCursorEnvelope;
};
