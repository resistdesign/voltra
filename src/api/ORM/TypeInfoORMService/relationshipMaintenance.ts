import { canonicalRelationName } from "../../Indexing/rel/relationIdentity";
import { relationalCandidateSource } from "../../Indexing/rel/candidateSource";
import { encodeRelationEntityId } from "../../Indexing/rel/entityIdentity";
import { validateRelationshipOperation } from "./validation";
import { TypeOperation } from "../../../common/TypeParsing/TypeInfo";
/** Generic relationship schema/endpoint evidence used by reads and Health. */
import { decodeRelationEntityId } from "../../Indexing/rel/entityIdentity";
import {
  relationalRecordEdge,
  type RelationalStorageRecord,
} from "../../Indexing/rel/RelationalIndexBackend";
import type { EdgeKey } from "../../Indexing/rel/Types";
import { DATA_ITEM_DB_DRIVER_ERRORS } from "../drivers/common";
import type { ORMServiceContext } from "./ServiceContext";
import { getDriverInternal } from "./driverUtils";

/** Current native relationship definitions, derived from configured TypeInfo only. */
export const relationshipDescriptors = (service: ORMServiceContext) =>
  Object.entries(service.config.typeInfoMap).flatMap(([fromTypeName, info]) =>
    Object.entries(info.fields ?? {}).flatMap(([fieldName, field]) =>
      typeof field.typeReference === "string" &&
      service.config.typeInfoMap[field.typeReference]
        ? [
            {
              fromTypeName,
              fieldName,
              toTypeName: field.typeReference,
              single: !field.array,
              relation: canonicalRelationName(fromTypeName, fieldName),
            },
          ]
        : [],
    ),
  );

/** Canonical existence and primary schema validation, without caller policy. */
export const verifyRelationshipEndpoint = async (
  service: ORMServiceContext,
  typeName: string,
  id: string | number,
) => {
  const info = service.config.typeInfoMap[typeName],
    primary = info?.primaryField;
  if (!primary || info.fields?.[primary]?.type !== typeof id)
    return { exists: false, strong: true, schemaInvalid: true };
  const driver = getDriverInternal(service, typeName),
    read = driver.readItemStronglyConsistent;
  try {
    const item = await (read ? read.call(driver, id) : driver.readItem(id));
    return { exists: item?.[primary] === id, strong: !!read };
  } catch (error: any) {
    if (error?.message !== DATA_ITEM_DB_DRIVER_ERRORS.ITEM_NOT_FOUND)
      throw error;
    return { exists: false, strong: !!read };
  }
};

/** Resolve a native edge only when relation, typed endpoints and cardinality fit one current definition. */
export const resolveRelationshipEdge = (
  service: ORMServiceContext,
  key: EdgeKey,
) => {
  const config = service.config.indexing?.relations;
  if (!config) return undefined;
  const decode = decodeRelationEntityId;
  const matches = relationshipDescriptors(service)
    .filter((d) => d.relation === key.relation)
    .flatMap((d) => {
      try {
        return [
          {
            ...d,
            fromId: decode(d.fromTypeName, key.from),
            toId: decode(d.toTypeName, key.to),
          },
        ];
      } catch {
        return [];
      }
    });
  return matches.length === 1 ? matches[0] : undefined;
};

/** Verify both current canonical endpoints; invalid edges never enter relational candidate sets. */
export const validRelationshipEdge = async (
  service: ORMServiceContext,
  key: EdgeKey,
) => {
  const descriptor = resolveRelationshipEdge(service, key);
  if (!descriptor) return false;
  const from = await verifyRelationshipEndpoint(
      service,
      descriptor.fromTypeName,
      descriptor.fromId,
    ),
    to = await verifyRelationshipEndpoint(
      service,
      descriptor.toTypeName,
      descriptor.toId,
    );
  return from.exists && to.exists;
};

/** Audit/repair a versioned relationship record using fresh evidence; ambiguous mirrors are reported only. */
export const inspectRelationshipRecord = async (
  service: ORMServiceContext,
  record: RelationalStorageRecord,
  repair = false,
) => {
  if (
    !Number.isSafeInteger(record.version) ||
    typeof record.entityId !== "string" ||
    typeof record.relation !== "string" ||
    typeof record.otherId !== "string" ||
    !["out", "in", "state", "locator"].includes(record.direction)
  )
    return {
      issues: ["ambiguousUnversionedRecord"],
      repaired: false,
      strong: false,
    };
  const backend = service.config.indexing?.relations?.backend;
  if (!backend?.inspectRecord || !backend.repairRecord || !backend.readRecord)
    return {
      issues: ["maintenanceUnsupported"],
      repaired: false,
      strong: false,
    };
  const current = await backend.readRecord?.(record);
  if (!current || current.version !== record.version)
    return { issues: [], repaired: false, strong: false };
  if (!current.active && !current.pending)
    return {
      issues: await backend.inspectRecord(current),
      strong: true,
      repaired: false,
    };
  const observedEdge =
    current.direction === "state" && !current.active && current.pending
      ? { ...relationalRecordEdge(current).key, to: current.pending.to }
      : relationalRecordEdge(current).key;
  const descriptor = resolveRelationshipEdge(service, observedEdge);
  if (!descriptor)
    return {
      issues: [
        "unscopedRelationship",
        ...(await backend.inspectRecord(current)),
      ],
      repaired: false,
      strong: false,
    };

  const from = await verifyRelationshipEndpoint(
    service,
    descriptor.fromTypeName,
    descriptor.fromId,
  );
  const to = await verifyRelationshipEndpoint(
    service,
    descriptor.toTypeName,
    descriptor.toId,
  );
  const definitionInvalid =
    descriptor.single !== current.single ||
    from.schemaInvalid ||
    to.schemaInvalid;
  const endpointInvalid = !definitionInvalid && (!from.exists || !to.exists);
  const strong = definitionInvalid || (from.strong && to.strong);
  const issues = [
    ...(definitionInvalid
      ? ["relationshipDefinitionMismatch"]
      : endpointInvalid
        ? ["relationshipEndpointMissing"]
        : []),
    ...(await backend.inspectRecord(current)),
  ];
  let repairAttempted = false;
  const attempt = async (operation: () => Promise<boolean>) => {
    repairAttempted = true;
    try {
      return await operation();
    } catch {
      issues.push("relationshipRepairFailed");
      return false;
    }
  };
  if (
    current.direction === "state" &&
    current.pending &&
    current.active &&
    !definitionInvalid &&
    !endpointInvalid
  ) {
    const pending = resolveRelationshipEdge(service, {
      ...observedEdge,
      to: current.pending.to,
    });
    let invalid = false;
    if (pending) {
      const a = await verifyRelationshipEndpoint(
          service,
          pending.fromTypeName,
          pending.fromId,
        ),
        b = await verifyRelationshipEndpoint(
          service,
          pending.toTypeName,
          pending.toId,
        );
      invalid =
        !a.schemaInvalid &&
        !b.schemaInvalid &&
        a.strong &&
        b.strong &&
        (!a.exists || !b.exists);
    }
    if (invalid) {
      issues.push("pendingEndpointInvalid");
      const repaired =
        repair && backend.cancelPending
          ? await attempt(() => backend.cancelPending!(current))
          : false;
      return { issues, strong: true, repaired, repairAttempted };
    }
  }
  let repaired = false;
  if (repair && strong && issues.length) {
    if (current.direction === "state" && endpointInvalid) {
      // Re-read canonical evidence immediately before the version-guarded invalidation.
      const fresh = resolveRelationshipEdge(service, observedEdge);
      let stillInvalid = false;
      if (fresh && fresh.single === current.single) {
        const a = await verifyRelationshipEndpoint(
          service,
          fresh.fromTypeName,
          fresh.fromId,
        );
        const b = await verifyRelationshipEndpoint(
          service,
          fresh.toTypeName,
          fresh.toId,
        );
        stillInvalid =
          !a.schemaInvalid &&
          !b.schemaInvalid &&
          a.strong &&
          b.strong &&
          (!a.exists || !b.exists);
      }
      if (stillInvalid && backend.invalidateRecord)
        repaired = await attempt(() => backend.invalidateRecord!(current));
    } else if (
      (!definitionInvalid && !endpointInvalid) ||
      (current.direction !== "state" && issues.includes("staleMirror")) ||
      (current.direction === "locator" &&
        issues.some((issue) =>
          [
            "staleAuthorityLocator",
            "orphanAuthorityLocator",
            "authorityLocatorMismatch",
          ].includes(issue),
        ))
    ) {
      repaired = await attempt(() => backend.repairRecord!(current));
    }
  }
  return { issues, repaired, strong, repairAttempted };
};

/** ORM-bound native source for later relational expressions; no new public criteria syntax. */
export const createRelationshipCandidateSource = (
  service: ORMServiceContext,
  config: {
    fromTypeName: string;
    fieldName: string;
    direction: "out" | "in";
    entityId: string | number;
  },
) => {
  const relations = service.config.indexing?.relations;
  if (!relations) throw new Error("RELATIONSHIP_NATIVE_BACKEND_REQUIRED");
  const definition = relationshipDescriptors(service).find(
    (d) =>
      d.fromTypeName === config.fromTypeName &&
      d.fieldName === config.fieldName,
  );
  if (!definition) throw new Error("INVALID_RELATIONSHIP");
  validateRelationshipOperation(
    service,
    {
      fromTypeName: definition.fromTypeName,
      fromTypeFieldName: definition.fieldName,
    },
    TypeOperation.READ,
  );
  const sourceType =
    config.direction === "out"
      ? definition.fromTypeName
      : definition.toTypeName;
  const memberType =
    config.direction === "out"
      ? definition.toTypeName
      : definition.fromTypeName;
  const primary = service.config.typeInfoMap[sourceType].primaryField!;
  if (
    service.config.typeInfoMap[sourceType].fields?.[primary]?.type !==
    typeof config.entityId
  )
    throw new Error("INVALID_RELATIONSHIP_IDENTITY");
  const source = relationalCandidateSource({
    backend: relations.backend,
    entityId: encodeRelationEntityId(sourceType, config.entityId),
    relation: definition.relation!,
    direction: config.direction,
    memberType,
    single: definition.single,
    verify: async (key) => {
      if (key.relation !== definition.relation) return false;
      const anchor = encodeRelationEntityId(sourceType, config.entityId);
      if ((config.direction === "out" ? key.from : key.to) !== anchor)
        return false;
      const exact = resolveRelationshipEdge(service, key);
      return (
        !!exact &&
        exact.fromTypeName === definition.fromTypeName &&
        exact.fieldName === definition.fieldName &&
        exact.toTypeName === definition.toTypeName &&
        exact.single === definition.single &&
        (await validRelationshipEdge(service, key))
      );
    },
  });
  source.logicalIdentity = {
    fromType: definition.fromTypeName,
    field: definition.fieldName,
    direction: config.direction,
    entity: config.entityId,
    memberType,
  };
  return source;
};
