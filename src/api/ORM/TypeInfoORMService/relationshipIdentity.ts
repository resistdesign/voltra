import { canonicalRelationName } from "../../Indexing/rel/relationIdentity";
/** Canonical relationship collection identities preserve typed member order within a scoped origin. */
import type { ItemRelationshipOriginItemInfo } from "../../../common/ItemRelationshipInfoTypes";
import { encodeIndexScalarIdentity } from "../../Indexing/IndexTable";
/** Prefix shared by one typed origin/field/target-schema collection. */
export const canonicalRelationshipPrefix = (
  origin: ItemRelationshipOriginItemInfo,
  targetType: string,
  multiple: boolean,
): string =>
  `r2#${encodeURIComponent(canonicalRelationName(origin.fromTypeName, origin.fromTypeFieldName))}#${encodeIndexScalarIdentity(origin.fromTypePrimaryFieldValue)}#${encodeURIComponent(targetType)}#${multiple ? "many" : "one"}#`;
/** One origin slot for singles or one typed target for each multiple edge. */
export const canonicalRelationshipKey = (
  origin: ItemRelationshipOriginItemInfo,
  targetType: string,
  multiple: boolean,
  targetId: string | number,
): string =>
  canonicalRelationshipPrefix(origin, targetType, multiple) +
  (multiple ? encodeIndexScalarIdentity(targetId) : "slot");
