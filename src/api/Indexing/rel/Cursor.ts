/** A bounded, query-bound logical relationship position. Never physical execution state. */
export type RelationalCursorState = { lastId: string; scope: string };
/** Encode a logical opposite-entity position. */
export const encodeRelationalCursor = (
  state?: RelationalCursorState,
): string | undefined => {
  if (!state) return undefined;
  const cursor = JSON.stringify({
    version: 2,
    scope: state.scope,
    after: state.lastId,
  });
  if (cursor.length > 8192) throw new Error("RELATIONSHIP_CURSOR_TOO_LARGE");
  return cursor;
};
/** Validate untrusted shape, scope and size without requiring the boundary still exist. */
export const decodeRelationalCursor = (
  cursor?: string,
  scope?: string,
): RelationalCursorState | undefined => {
  if (cursor === undefined) return undefined;
  try {
    if (cursor.length > 8192) throw 0;
    const value = JSON.parse(cursor);
    if (
      !value ||
      Object.keys(value).sort().join() !== "after,scope,version" ||
      value.version !== 2 ||
      typeof value.scope !== "string" ||
      typeof value.after !== "string" ||
      (scope !== undefined && value.scope !== scope)
    )
      throw 0;
    return { lastId: value.after, scope: value.scope };
  } catch {
    throw new Error("INVALID_RELATIONAL_CURSOR");
  }
};
