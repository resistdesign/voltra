import { canonicalRelationName } from "../../Indexing/rel/relationIdentity";
/** Public relationship pages use the existing set planner and emitted-only v3 positions. */
import type { ListRelationshipsConfig } from "../../../common/SearchTypes";
import type { ItemRelationshipInfo } from "../../../common/ItemRelationshipInfoTypes";
import { searchIndex } from "../../Indexing/query/SearchIndex";
import { encodeRelationEntityId } from "../../Indexing/rel/entityIdentity";
import { canonicalQueryBackend } from "./canonicalQueries";
import { canonicalRelationshipSource } from "./canonicalRelationships";
import { canonicalRelationshipKey } from "./relationshipIdentity";
import { createRelationshipCandidateSource } from "./relationshipMaintenance";
import type { ORMServiceContext } from "./ServiceContext";

/** Exact current canonical endpoint membership, native refill, typed ordering and shared bounds. */
export const listRelationshipSet = async (
  service: ORMServiceContext,
  config: ListRelationshipsConfig,
  targetType: string,
) => {
  const origin = config.relationshipItemOrigin;
  const multiple =
    !!service.config.typeInfoMap[origin.fromTypeName].fields?.[
      origin.fromTypeFieldName
    ]?.array;
  const relations = service.config.indexing?.relations;
  const source = relations
    ? createRelationshipCandidateSource(service, {
        fromTypeName: origin.fromTypeName,
        fieldName: origin.fromTypeFieldName,
        direction: "out",
        entityId: origin.fromTypePrimaryFieldValue,
      })
    : canonicalRelationshipSource(service, origin, targetType, multiple);
  const info = service.config.typeInfoMap[targetType];
  const primary = info.primaryField!;
  const result = await searchIndex(
    service.config.indexing?.backend ?? canonicalQueryBackend(),
    { type: "all" },
    {
      typeName: targetType,
      idType: info.fields?.[primary]?.type === "number" ? "number" : "string",
      allItems: source,
      limit: config.itemsPerPage,
      cursor: config.cursor,
      limits: service.config.indexing?.limits,
      // Source membership verifies schema, authoritative edges and both current endpoints.
      verifyCandidates: async (ids) => ids.map((id) => ({ id, order: [] })),
    },
  );
  const items: ItemRelationshipInfo[] = result.candidateIds.map((id) => ({
    id: relations
      ? JSON.stringify([
          encodeRelationEntityId(
            origin.fromTypeName,
            origin.fromTypePrimaryFieldValue,
          ),
          canonicalRelationName(origin.fromTypeName, origin.fromTypeFieldName),
          encodeRelationEntityId(targetType, id),
        ])
      : canonicalRelationshipKey(origin, targetType, multiple, id),
    ...origin,
    toTypePrimaryFieldValue: id,
  }));
  return { items, cursor: result.cursor };
};
