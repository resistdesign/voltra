import {
  IndexQueryError,
  IndexQueryErrorCode,
  type VerifiedIndexCandidate,
} from "./Types";

/** Alpha cutover: only a disclosable logical position, never suspended execution. */
export const INDEX_SEARCH_CURSOR_VERSION = 3;
/** Untrusted public boundary. Query identity detects mistakes, never grants access. */
export type IndexSearchCursorEnvelope = {
  version: 3;
  query: string;
  after: Pick<VerifiedIndexCandidate, "id" | "order">;
};

/** Deterministic JSON serialization used for expression and plan identity. */
export const stableStringify = (value: unknown): string => {
  type Frame =
    | { node: unknown }
    | { text: string }
    | { exit: object; text: string };
  const chunks: string[] = [];
  const pending: Frame[] = [{ node: value }];
  const active = new Set<object>();
  const omitted = (item: unknown) =>
    item === undefined ||
    typeof item === "function" ||
    typeof item === "symbol";
  while (pending.length) {
    const frame = pending.pop()!;
    if ("text" in frame) {
      chunks.push(frame.text);
      if ("exit" in frame) active.delete(frame.exit);
      continue;
    }
    const node = frame.node;
    if (!node || typeof node !== "object") {
      chunks.push(JSON.stringify(node));
      continue;
    }
    if (active.has(node)) throw new TypeError("Cyclic query identity.");
    active.add(node);
    if (Array.isArray(node)) {
      chunks.push("[");
      pending.push({ exit: node, text: "]" });
      for (let index = node.length - 1; index >= 0; index--) {
        const child = node[index];
        pending.push({ node: omitted(child) ? null : child });
        if (index > 0) pending.push({ text: "," });
      }
    } else {
      chunks.push("{");
      pending.push({ exit: node, text: "}" });
      const keys = Object.keys(node).sort();
      const record = node as Record<string, unknown>;
      let hasFollowing = false;
      for (let index = keys.length - 1; index >= 0; index--) {
        const key = keys[index];
        const child = record[key];
        if (omitted(child)) continue;
        if (hasFollowing) pending.push({ text: "," });
        pending.push({ node: child }, { text: `${JSON.stringify(key)}:` });
        hasFollowing = true;
      }
    }
  }
  return chunks.join("");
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
  typeof value === "string" ||
  (typeof value === "number" &&
    Number.isFinite(value) &&
    !Object.is(value, -0));

/** Encode only the last emitted authorized tuple and typed identity. */
export const encodeIndexSearchCursor = (
  cursor: IndexSearchCursorEnvelope,
): string => {
  const token = JSON.stringify(cursor);
  decodeIndexSearchCursor(token, cursor.query, cursor.after.order.length);
  return token;
};
/** Strictly validate every public field before it can influence traversal. */
export const decodeIndexSearchCursor = (
  token: string | undefined,
  query: string,
  arity: number,
): IndexSearchCursorEnvelope | undefined => {
  if (token === undefined) return undefined;
  if (typeof token !== "string" || !token) return invalid();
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
      (typeof id === "string" && id.length > 0) ||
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
