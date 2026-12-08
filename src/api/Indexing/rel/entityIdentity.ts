import { normalizeDocId } from "../docId";
import type { DocId } from "../Types";
/** Collision-safe typed endpoint identity; the raw suffix preserves native document-ID ordering. */
export const encodeRelationEntityId = (typeName: string, id: DocId): string => {
  if (
    !typeName ||
    (typeof id !== "string" && typeof id !== "number") ||
    (typeof id === "number" && !Number.isFinite(id))
  )
    throw new Error("INVALID_RELATION_ENTITY");
  id = normalizeDocId(id, "relationship identity");
  if (typeof id === "string") encodeURIComponent(id);
  return `e1#${encodeURIComponent(typeName)}#${typeof id === "number" ? "n" : "s"}#${Object.is(id, -0) ? 0 : id}`;
};
/** Decode and validate an endpoint without guessing its type or coercing strings to numbers. */
export const decodeRelationEntityId = (
  typeName: string,
  entityId: string,
): DocId => {
  const prefix = `e1#${encodeURIComponent(typeName)}#`;
  if (!entityId.startsWith(prefix))
    throw new Error("INVALID_RELATION_ENTITY_TYPE");
  const suffix = entityId.slice(prefix.length),
    raw = suffix.slice(2);
  const value = suffix.startsWith("n#") ? Number(raw) : raw;
  if (encodeRelationEntityId(typeName, value) !== entityId)
    throw new Error("INVALID_RELATION_ENTITY");
  return value;
};
