/** Canonical TypeInfo relationship identity, independent of storage and application naming. */
const component = (value: string): string => {
  if (typeof value !== "string" || !value.length)
    throw new Error("INVALID_RELATION_DEFINITION");
  try {
    return encodeURIComponent(value).replace(/\./g, "%2E");
  } catch {
    throw new Error("INVALID_RELATION_DEFINITION");
  }
};
/** Full declared TypeInfo name and field path; ordinary names remain e.g. Contact.manager. */
export const canonicalRelationName = (
  fromTypeName: string,
  fieldPath: string,
): string => `${component(fromTypeName)}.${component(fieldPath)}`;
/** State and reverse discovery partitions are endpoint-wide, independent of current definitions. */
export const relationalPartitionRelation = (
  direction: string,
  relation: string,
): string => (direction === "state" || direction === "locator" ? "" : relation);
