import type { DocId } from "./Types";

/** The public position in a document-ordered full-text query. */
export type TextSearchPosition = { lastDocId: DocId; query: string };

type TextSearchMode = "lossy" | "exact";

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function base64UrlFromBytes(bytes: Uint8Array): string {
  let base64: string;

  if (typeof (globalThis as any).Buffer !== "undefined") {
    base64 = (globalThis as any).Buffer.from(bytes).toString("base64");
  } else {
    let bin = "";
    for (let i = 0; i < bytes.length; i += 1) {
      bin += String.fromCharCode(bytes[i]);
    }
    base64 = btoa(bin);
  }

  return base64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function bytesFromBase64Url(input: string): Uint8Array {
  const base64 = input.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64.padEnd(
    base64.length + ((4 - (base64.length % 4)) % 4),
    "=",
  );

  if (typeof (globalThis as any).Buffer !== "undefined") {
    return new Uint8Array((globalThis as any).Buffer.from(padded, "base64"));
  }

  const bin = atob(padded);
  const bytes = new Uint8Array(bin.length);

  for (let i = 0; i < bin.length; i += 1) {
    bytes[i] = bin.charCodeAt(i);
  }

  return bytes;
}

function encode(mode: TextSearchMode, position: TextSearchPosition): string {
  const { query, lastDocId } = position;
  return base64UrlFromBytes(
    textEncoder.encode(JSON.stringify({ v: 4, mode, query, lastDocId })),
  );
}

function decode(
  mode: TextSearchMode,
  cursor?: string,
  expectedQuery?: string,
): TextSearchPosition | undefined {
  if (cursor === undefined) return undefined;
  let payload;
  try {
    if (typeof cursor !== "string" || !/^[a-zA-Z0-9_-]+$/.test(cursor))
      throw new Error();
    payload = JSON.parse(textDecoder.decode(bytesFromBase64Url(cursor)));
  } catch {
    throw new Error("Invalid cursor payload.");
  }
  if (
    !payload ||
    Array.isArray(payload) ||
    Object.keys(payload).length !== 4 ||
    payload.v !== 4 ||
    payload.mode !== mode ||
    typeof payload.query !== "string" ||
    !/^[a-z0-9]{1,7}$/.test(payload.query) ||
    !(
      (typeof payload.lastDocId === "string" && payload.lastDocId.length > 0) ||
      (typeof payload.lastDocId === "number" &&
        Number.isFinite(payload.lastDocId) &&
        !Object.is(payload.lastDocId, -0))
    )
  )
    throw new Error("Invalid cursor payload.");
  if (expectedQuery !== undefined && payload.query !== expectedQuery)
    throw new Error("Cursor does not match the requested text query.");
  return { query: payload.query, lastDocId: payload.lastDocId };
}

/** Encode the last emitted lossy match. */
export const encodeLossyCursor = (position: TextSearchPosition): string =>
  encode("lossy", position);
/** Validate a lossy text position. */
export const decodeLossyCursor = (
  cursor?: string,
  query?: string,
): TextSearchPosition | undefined => decode("lossy", cursor, query);
/** Encode the last emitted exact phrase match. */
export const encodeExactCursor = (position: TextSearchPosition): string =>
  encode("exact", position);
/** Validate an exact text position. */
export const decodeExactCursor = (
  cursor?: string,
  query?: string,
): TextSearchPosition | undefined => decode("exact", cursor, query);
