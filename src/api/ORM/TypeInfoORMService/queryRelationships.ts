/** Typed relationship candidate sources for the single query engine. */
import type { RelationshipCriterion } from "../../../common/SearchTypes";
import type { DocId } from "../../Indexing/Types";
import type { CandidateSource } from "../../Indexing/query/Types";
import { compareDocId } from "../../Indexing/docId";
import { stableStringify } from "../../Indexing/query/Cursor";
import { canonicalRelationshipSource } from "./canonicalRelationships";
import { canonicalRelationshipKey } from "./relationshipIdentity";
import { getRelationshipDriverInternal } from "./driverUtils";
import {
  createRelationshipCandidateSource,
  verifyRelationshipEndpoint,
} from "./relationshipMaintenance";
import { resolveQueryRelationship } from "./queryValidation";
import type { ORMServiceContext } from "./ServiceContext";

/** Native adjacency in either direction, retaining exact definition and endpoint checks. */
export const createQueryRelationshipSource = (
  service: ORMServiceContext,
  type: string,
  relation: RelationshipCriterion["related"],
  anchor: DocId,
): CandidateSource => {
  const definition = resolveQueryRelationship(service, type, relation);
  if (service.config.indexing?.relations)
    return createRelationshipCandidateSource(service, {
      fromTypeName: definition.fromTypeName,
      fieldName: definition.fieldName,
      direction: relation.direction,
      entityId: anchor,
    });
  const origin = {
    fromTypeName: definition.fromTypeName,
    fromTypeFieldName: definition.fieldName,
    fromTypePrimaryFieldValue: anchor,
  };
  if (relation.direction === "out")
    return canonicalRelationshipSource(
      service,
      origin,
      definition.toTypeName,
      !definition.single,
    );
  const driver = getRelationshipDriverInternal(
    service,
    definition.fromTypeName,
    definition.fieldName,
  );
  if (
    (!driver.listRelationshipMembers && !driver.listIncidentRelationships) ||
    !driver.readItemStronglyConsistent
  )
    throw new Error("RELATIONSHIP_ENDPOINT_SEEK_UNSUPPORTED");
  return {
    key: stableStringify(["canonicalIncoming", definition, anchor]),
    kind: "term",
    ordering: driver.listRelationshipMembers ? [] : undefined,
    read: async (paging, execution) => {
      execution.read();
      const logicalAfter = driver.listRelationshipMembers
        ? paging.cursor
          ? (JSON.parse(paging.cursor) as string | number)
          : paging.after?.id
        : undefined;
      const members = driver.listRelationshipMembers
        ? await driver.listRelationshipMembers(
            {
              fromTypeName: definition.fromTypeName,
              fieldName: definition.fieldName,
              toTypeName: definition.toTypeName,
              multiple: !definition.single,
              direction: "in",
              entityId: anchor,
            },
            { limit: paging.limit, after: logicalAfter },
          )
        : undefined;
      // Incident record positions are unordered candidates, never logical member boundaries.
      const incident = !members
        ? await driver.listIncidentRelationships!(
            { typeName: definition.toTypeName, id: anchor },
            { limit: paging.limit, after: paging.cursor },
          )
        : undefined;
      const page = members
        ? {
            items: members.members.map((member) => member.item),
            hasMore: members.hasMore,
            lastId: members.lastId,
            evaluatedCount: members.evaluatedCount,
          }
        : incident!;
      execution.examine(page.evaluatedCount);
      const candidates = [];
      const entries = members
        ? members.members
        : page.items.map((item) => ({
            id: item.fromTypePrimaryFieldValue,
            item,
          }));
      for (const { id, item } of entries) {
        const stored = item as typeof item & {
          toTypeName?: string;
          multiple?: boolean;
        };
        if (
          item.fromTypeName !== definition.fromTypeName ||
          item.fromTypeFieldName !== definition.fieldName ||
          stored.toTypeName !== definition.toTypeName ||
          stored.multiple !== !definition.single ||
          item.toTypePrimaryFieldValue !== anchor ||
          id !== item.fromTypePrimaryFieldValue ||
          item.id !==
            canonicalRelationshipKey(
              item,
              definition.toTypeName,
              !definition.single,
              anchor,
            )
        )
          continue;
        execution.read(2);
        if (
          (
            await verifyRelationshipEndpoint(
              service,
              definition.fromTypeName,
              item.fromTypePrimaryFieldValue,
            )
          ).exists &&
          (
            await verifyRelationshipEndpoint(
              service,
              definition.toTypeName,
              anchor,
            )
          ).exists
        )
          candidates.push({ id: item.fromTypePrimaryFieldValue });
      }
      if (
        page.hasMore &&
        (page.lastId === undefined ||
          (members
            ? logicalAfter !== undefined &&
              compareDocId(page.lastId, logicalAfter) <= 0
            : page.lastId === paging.cursor))
      )
        throw new Error("RELATIONSHIP_NON_ADVANCING_SOURCE");
      return {
        candidates,
        cursor: page.hasMore
          ? members
            ? JSON.stringify(page.lastId)
            : String(page.lastId)
          : undefined,
      };
    },
    contains: async (ids, execution) => {
      const result = [];
      for (const id of ids) {
        const source = canonicalRelationshipSource(
          service,
          { ...origin, fromTypePrimaryFieldValue: id },
          definition.toTypeName,
          !definition.single,
        );
        if ((await source.contains!([anchor], execution)).length)
          result.push({ id, order: [] });
      }
      return result;
    },
  };
};
