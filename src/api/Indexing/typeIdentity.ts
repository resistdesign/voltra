import { qualifyIndexField } from "./fieldQualification";
/** Reserved per-type membership field in the ordinary structured term index.
 * It is never an application property or query result collection. */
export const typeIdentityField = (typeName: string): string =>
  qualifyIndexField(typeName, "\u0000items");

/** Decode only reserved identity-membership field names, including removed types. */
export const typeFromIdentityField = (field: string): string | undefined => {
  const parts = field.split("#");
  if (parts.length !== 3 || parts[0] !== "f1" || parts[2] !== "%00items")
    return undefined;
  try {
    return decodeURIComponent(parts[1]);
  } catch {
    return undefined;
  }
};
