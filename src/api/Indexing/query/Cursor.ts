import type { DocId } from "../Types";
import {
  IndexQueryError,
  IndexQueryErrorCode,
  type IndexCandidate,
  type IndexOrderTuple,
  type IndexSearchLimits,
  type QueryCursorCodec,
} from "./Types";

/** The sole stateless set-query continuation format. Old offsets are rejected. */
export const INDEX_SEARCH_CURSOR_VERSION = 2;

/** Bounded per-source progress and exact keyset boundary; never a result set. */
export type IndexSearchCursorEnvelope = {
  version: typeof INDEX_SEARCH_CURSOR_VERSION;
  queryFingerprint: string;
  planFingerprint: string;
  sourceKey: string;
  strategy: "stream" | "exact";
  selection?: Record<string, number>;
  progress?: { cursor?: string; done: boolean; ready: IndexCandidate[] };
  after?: { id: DocId; order: IndexOrderTuple };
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

/** Small deterministic fingerprint; identity protection, not cryptography. */
export const fingerprintIndexQuery = (value: unknown): string => {
  const input = stableStringify(value);
  let hash = 0x811c9dc5;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
};

const bytesToBase64 = (bytes: Uint8Array): string =>
  btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
const base64ToBytes = (value: string): Uint8Array =>
  Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/")), (char) =>
    char.charCodeAt(0),
  );

/**
 * Create a portable AES-256-GCM cursor codec from a stable server secret (at
 * least 32 UTF-8 bytes). Share the secret across instances; rotate to invalidate
 * continuations. No key or plaintext identifier is included in the token.
 */
export const createQueryCursorCodec = (secret: string): QueryCursorCodec => {
  if (new TextEncoder().encode(secret).length < 32)
    throw new Error(
      "Query cursor secret must contain at least 32 UTF-8 bytes.",
    );
  const key = crypto.subtle
    .digest("SHA-256", new TextEncoder().encode(secret))
    .then((bytes) =>
      crypto.subtle.importKey("raw", bytes, "AES-GCM", false, [
        "encrypt",
        "decrypt",
      ]),
    );
  return {
    seal: async (plaintext) => {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const encrypted = new Uint8Array(
        await crypto.subtle.encrypt(
          {
            name: "AES-GCM",
            iv,
            additionalData: new TextEncoder().encode("voltra-query-v2"),
          },
          await key,
          new TextEncoder().encode(plaintext),
        ),
      );
      const token = new Uint8Array(iv.length + encrypted.length);
      token.set(iv);
      token.set(encrypted, iv.length);
      return bytesToBase64(token);
    },
    open: async (ciphertext) => {
      const bytes = base64ToBytes(ciphertext);
      if (bytes.length < 29) throw new Error("Invalid protected continuation.");
      return new TextDecoder().decode(
        await crypto.subtle.decrypt(
          {
            name: "AES-GCM",
            iv: bytes.slice(0, 12),
            additionalData: new TextEncoder().encode("voltra-query-v2"),
          },
          await key,
          bytes.slice(12),
        ),
      );
    },
  };
};

/** Cryptographic identity for normalized queries, plans, types and authorization scope. */
export const queryDigest = async (value: unknown): Promise<string> =>
  bytesToBase64(
    new Uint8Array(
      await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(stableStringify(value)),
      ),
    ),
  );

/** Encrypt and authenticate bounded continuation state. */
export const encodeIndexSearchCursor = async (
  cursor: IndexSearchCursorEnvelope,
  limits: IndexSearchLimits,
  codec?: QueryCursorCodec,
): Promise<string> => {
  if (!codec)
    throw new IndexQueryError(
      IndexQueryErrorCode.CURSOR_PROTECTION_REQUIRED,
      "Configure a stable server cursor secret/codec to paginate queries.",
    );
  const plaintext = stableStringify(cursor);
  if (new TextEncoder().encode(plaintext).length > limits.maxCursorBytes)
    throw new IndexQueryError(
      IndexQueryErrorCode.BUDGET_EXCEEDED,
      "Query continuation exceeds maxCursorBytes; reduce sourcePageSize or increase the bounded cursor budget.",
    );
  const token = await codec.seal(plaintext);
  if (token.length > limits.maxCursorBytes)
    throw new IndexQueryError(
      IndexQueryErrorCode.BUDGET_EXCEEDED,
      "Protected query continuation exceeds maxCursorBytes.",
    );
  return token;
};

/** Authenticate before parsing; reject unprotected, malformed and obsolete cursors. */
export const decodeIndexSearchCursor = async (
  token: string | undefined,
  limits: IndexSearchLimits,
  codec?: QueryCursorCodec,
): Promise<IndexSearchCursorEnvelope | undefined> => {
  if (!token) return undefined;
  if (!codec || token.length > limits.maxCursorBytes)
    throw new IndexQueryError(
      IndexQueryErrorCode.INVALID_CURSOR,
      "Invalid or unprotected query continuation.",
    );
  try {
    const cursor = JSON.parse(
      await codec.open(token),
    ) as IndexSearchCursorEnvelope;
    if (
      cursor.version !== INDEX_SEARCH_CURSOR_VERSION ||
      typeof cursor.queryFingerprint !== "string" ||
      typeof cursor.planFingerprint !== "string" ||
      typeof cursor.sourceKey !== "string" ||
      !["stream", "exact"].includes(cursor.strategy)
    )
      throw new Error();
    if (
      cursor.progress &&
      (!Array.isArray(cursor.progress.ready) ||
        typeof cursor.progress.done !== "boolean" ||
        cursor.progress.ready.length >
          limits.maxSortCandidates + limits.sourcePageSize)
    )
      throw new Error();
    return cursor;
  } catch {
    throw new IndexQueryError(
      IndexQueryErrorCode.INVALID_CURSOR,
      "Invalid or unauthenticated query continuation.",
    );
  }
};
