import { validateRelationshipItem } from "../../../common/ItemRelationships/ItemRelationshipValidation";
import {
  canonicalRelationshipKey,
  canonicalRelationshipPrefix,
} from "./relationshipIdentity";
import type { CandidateSource } from "../../Indexing/query/Types";
import { compareDocId } from "../../Indexing/docId";
import type { TypeInfoORMIndexMaintenanceTypeDescriptor } from "./Types";
import { DATA_ITEM_DB_DRIVER_ERRORS } from "../drivers/common";
/** Canonical relationship collections: native keyset enumeration and snapshot safety. */
import type {
  ItemRelationshipInfo,
  ItemRelationshipOriginItemInfo,
} from "../../../common/ItemRelationshipInfoTypes";
import type { ORMServiceContext } from "./ServiceContext";
import { getRelationshipDriverInternal } from "./driverUtils";
import {
  relationshipDescriptors,
  verifyRelationshipEndpoint,
} from "./relationshipMaintenance";

/** Canonical relationship authority stores its target type and cardinality, never inferred from a later schema. */
type StoredRelationship = ItemRelationshipInfo & {
  toTypeName: string;
  multiple: boolean;
};

/** One canonical relationship snapshot; the collection itself is authority, not a directional copy. */
export type CanonicalRelationshipSnapshot = {
  kind: "canonical";
  fromTypeName: string;
  fieldName: string;
  item: ItemRelationshipInfo;
};
/** Native typed-order source over canonical relationship authority; physical positions stay request-local. */
export const canonicalRelationshipSource = (
  service: ORMServiceContext,
  origin: ItemRelationshipOriginItemInfo,
  targetType: string,
  multiple: boolean,
): CandidateSource => {
  const driver = getRelationshipDriverInternal(
    service,
    origin.fromTypeName,
    origin.fromTypeFieldName,
  );
  if (!driver.listItemsByIdentity && !driver.listRelationshipMembers)
    throw new Error("RELATIONSHIP_IDENTITY_SEEK_UNSUPPORTED");
  const prefix = canonicalRelationshipPrefix(origin, targetType, multiple);
  const eligible = (
    item: Partial<ItemRelationshipInfo>,
  ): item is StoredRelationship => {
    const row = item as Partial<StoredRelationship>;
    return (
      row.fromTypeName === origin.fromTypeName &&
      row.fromTypeFieldName === origin.fromTypeFieldName &&
      row.fromTypePrimaryFieldValue === origin.fromTypePrimaryFieldValue &&
      row.toTypeName === targetType &&
      row.multiple === multiple &&
      (typeof row.toTypePrimaryFieldValue === "string" ||
        typeof row.toTypePrimaryFieldValue === "number") &&
      row.id ===
        canonicalRelationshipKey(
          origin,
          targetType,
          multiple,
          row.toTypePrimaryFieldValue,
        )
    );
  };
  const endpoints = async (item: ItemRelationshipInfo) =>
    (
      await verifyRelationshipEndpoint(
        service,
        origin.fromTypeName,
        origin.fromTypePrimaryFieldValue,
      )
    ).exists &&
    (
      await verifyRelationshipEndpoint(
        service,
        targetType,
        item.toTypePrimaryFieldValue,
      )
    ).exists;
  return {
    key: prefix,
    kind: "term",
    ordering: [],
    logicalIdentity: {
      fromType: origin.fromTypeName,
      field: origin.fromTypeFieldName,
      direction: "out",
      entity: origin.fromTypePrimaryFieldValue,
      memberType: targetType,
    },
    read: async (options, execution) => {
      execution.read();
      if (driver.listRelationshipMembers) {
        const after = options.cursor
          ? (JSON.parse(options.cursor) as string | number)
          : options.after?.id;
        const page = await driver.listRelationshipMembers(
          {
            fromTypeName: origin.fromTypeName,
            fieldName: origin.fromTypeFieldName,
            toTypeName: targetType,
            multiple,
            direction: "out",
            entityId: origin.fromTypePrimaryFieldValue,
          },
          { limit: options.limit, after },
        );
        execution.examine(page.evaluatedCount);
        const candidates = [];
        for (const { id, item } of page.members) {
          if (!eligible(item) || id !== item.toTypePrimaryFieldValue) continue;
          execution.read(2);
          if (await endpoints(item)) candidates.push({ id });
        }
        if (
          page.hasMore &&
          (page.lastId === undefined ||
            (after !== undefined && compareDocId(page.lastId, after) <= 0))
        )
          throw new Error("RELATIONSHIP_NON_ADVANCING_SOURCE");
        return {
          candidates,
          cursor: page.hasMore ? JSON.stringify(page.lastId) : undefined,
        };
      }
      const after =
        options.cursor ??
        (multiple && options.after
          ? canonicalRelationshipKey(
              origin,
              targetType,
              multiple,
              options.after.id,
            )
          : prefix);
      const page = await driver.listItemsByIdentity!({
        limit: options.limit,
        after,
      });
      execution.examine(page.items.length);
      const candidates = [];
      for (const item of page.items) {
        if (
          !eligible(item) ||
          (options.after &&
            compareDocId(item.toTypePrimaryFieldValue, options.after.id) <= 0)
        )
          continue;
        execution.read(2);
        if (await endpoints(item))
          candidates.push({ id: item.toTypePrimaryFieldValue });
      }
      const last = page.items.at(-1)?.id;
      if (page.hasMore && (last === undefined || last === after))
        throw new Error("RELATIONSHIP_NON_ADVANCING_SOURCE");
      return {
        candidates,
        cursor:
          page.hasMore && typeof last === "string" && last.startsWith(prefix)
            ? last
            : undefined,
      };
    },
    contains: async (ids, execution) => {
      const matches = [];
      for (const id of [...new Set(ids)]) {
        execution.read();
        execution.examine(1);
        let item;
        try {
          item = await (driver.readItemStronglyConsistent ?? driver.readItem)(
            canonicalRelationshipKey(origin, targetType, multiple, id),
          );
        } catch (error: any) {
          if (error?.message !== DATA_ITEM_DB_DRIVER_ERRORS.ITEM_NOT_FOUND)
            throw error;
          continue;
        }
        if (!eligible(item) || item.toTypePrimaryFieldValue !== id) continue;
        execution.read(2);
        if (await endpoints(item)) matches.push({ id, order: [] });
      }
      return matches;
    },
  };
};

/** Enumerate one current collection definition at a time; records carry exact observed snapshots. */
export const listCanonicalRelationshipSnapshots = async (
  service: ORMServiceContext,
  options: {
    limit: number;
    cursor?: string;
    previousDescriptors?: TypeInfoORMIndexMaintenanceTypeDescriptor[];
  },
) => {
  if (!service.config.getRelationshipDriver) return undefined;
  const driver = getRelationshipDriverInternal(service, "", "");
  if (
    !driver.listItemsByIdentity ||
    !driver.listIncidentRelationships ||
    !driver.inspectRelationshipEndpointIndex ||
    !driver.readItemStronglyConsistent ||
    !driver.deleteItemIfUnchanged
  )
    return {
      records: [] as CanonicalRelationshipSnapshot[],
      unsupported: true,
    };
  const position = options.cursor
    ? (JSON.parse(options.cursor) as { after: string })
    : undefined;
  const page = await driver.listItemsByIdentity({
    limit: options.limit,
    after: position?.after,
  });
  const records = page.items.map((item) => ({
    kind: "canonical" as const,
    fromTypeName: item.fromTypeName ?? "",
    fieldName: item.fromTypeFieldName ?? "",
    item: item as ItemRelationshipInfo,
  }));
  const last = page.items.at(-1)?.id;
  if (page.hasMore && (typeof last !== "string" || last === position?.after))
    throw new Error("RELATIONSHIP_NON_ADVANCING_SOURCE");
  return {
    records,
    evaluatedCount: page.items.length,
    cursor: page.hasMore ? JSON.stringify({ after: last }) : undefined,
  };
};

/** Fresh canonical evidence and atomic snapshot-guarded cleanup. Never delete a concurrent replacement. */
export const inspectCanonicalRelationship = async (
  service: ORMServiceContext,
  snapshot: CanonicalRelationshipSnapshot,
  repair: boolean,
  allowSchemaRepair = false,
  previousDescriptors: TypeInfoORMIndexMaintenanceTypeDescriptor[] = [],
) => {
  const driver = getRelationshipDriverInternal(
    service,
    snapshot.fromTypeName,
    snapshot.fieldName,
  );
  if (!driver.readItemStronglyConsistent)
    return {
      issues: ["strongConsistencyUnavailable"],
      strong: false,
      repaired: false,
    };
  let current;
  try {
    current = await driver.readItemStronglyConsistent(snapshot.item.id);
  } catch (error: any) {
    if (error?.message === DATA_ITEM_DB_DRIVER_ERRORS.ITEM_NOT_FOUND)
      return { issues: [], strong: true, repaired: false };
    throw error;
  }
  if (JSON.stringify(current) !== JSON.stringify(snapshot.item))
    return { issues: [], strong: true, repaired: false };
  const stored = current as Partial<StoredRelationship>;
  if (
    typeof stored.toTypeName !== "string" ||
    typeof stored.multiple !== "boolean"
  )
    return {
      issues: ["ambiguousUntypedRelationship"],
      strong: false,
      repaired: false,
    };
  if (!validateRelationshipItem(current as ItemRelationshipInfo, []).valid)
    return {
      issues: ["malformedCanonicalRelationship"],
      strong: false,
      repaired: false,
    };
  if (
    snapshot.item.id !==
    canonicalRelationshipKey(
      current as ItemRelationshipInfo,
      stored.toTypeName,
      stored.multiple,
      current.toTypePrimaryFieldValue!,
    )
  )
    return {
      issues: ["ambiguousCanonicalIdentity"],
      strong: false,
      repaired: false,
    };
  const currentOwner = relationshipDescriptors(service).some(
    (d) =>
      d.fromTypeName === current.fromTypeName &&
      d.fieldName === current.fromTypeFieldName,
  );
  const previousOwners = previousDescriptors.flatMap((d) =>
    (d.relationshipFields ?? []).filter(
      (field) =>
        d.typeName === current.fromTypeName &&
        field.fieldName === current.fromTypeFieldName &&
        field.toTypeName === stored.toTypeName &&
        field.single === !stored.multiple,
    ),
  );
  if (!currentOwner && previousOwners.length !== 1)
    return { issues: ["unscopedRelationship"], strong: false, repaired: false };
  const evidence = async () => {
    const descriptor = relationshipDescriptors(service).find(
      (d) =>
        d.fromTypeName === current.fromTypeName &&
        d.fieldName === current.fromTypeFieldName,
    );
    const from = descriptor
      ? await verifyRelationshipEndpoint(
          service,
          descriptor.fromTypeName,
          current.fromTypePrimaryFieldValue!,
        )
      : undefined;
    const to = descriptor
      ? await verifyRelationshipEndpoint(
          service,
          descriptor.toTypeName,
          current.toTypePrimaryFieldValue!,
        )
      : undefined;
    const schemaInvalid =
      !descriptor ||
      stored.toTypeName !== descriptor.toTypeName ||
      stored.multiple !== !descriptor.single ||
      !!(from?.schemaInvalid || to?.schemaInvalid);
    const strong = schemaInvalid || !!(from?.strong && to?.strong);
    const issues = schemaInvalid
      ? ["relationshipSchemaDrift"]
      : !from?.exists || !to?.exists
        ? ["relationshipEndpointMissing"]
        : [];
    return { schemaInvalid, strong, issues };
  };
  const initial = await evidence();
  const discovery = driver.inspectRelationshipEndpointIndex
    ? await driver.inspectRelationshipEndpointIndex(snapshot.item, false)
    : { issues: ["endpointIndexInspectionUnsupported"], repaired: false };
  let repaired = false;
  if (
    !initial.issues.length &&
    discovery.issues.length &&
    repair &&
    initial.strong &&
    driver.inspectRelationshipEndpointIndex
  )
    repaired = (
      await driver.inspectRelationshipEndpointIndex(snapshot.item, true)
    ).repaired;
  initial.issues.push(...discovery.issues);
  if (
    repair &&
    initial.strong &&
    initial.issues.some(
      (issue) =>
        issue !== "canonicalEndpointIndexMissing" &&
        issue !== "endpointIndexInspectionUnsupported",
    ) &&
    (!initial.schemaInvalid || allowSchemaRepair) &&
    driver.deleteItemIfUnchanged
  ) {
    const fresh = await evidence();
    if (
      fresh.strong &&
      fresh.issues.length &&
      (!fresh.schemaInvalid || allowSchemaRepair)
    )
      repaired = await driver.deleteItemIfUnchanged(
        snapshot.item.id,
        snapshot.item,
      );
  }
  return {
    issues:
      initial.issues.length && !driver.deleteItemIfUnchanged
        ? [...initial.issues, "snapshotRepairUnsupported"]
        : initial.issues,
    strong: initial.strong,
    repaired,
  };
};
