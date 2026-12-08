import { normalizeDocId } from "../../Indexing/docId";
import { buildIndexDocumentSortKey } from "../../Indexing/IndexTable";
import { OrderedKeyMap } from "./common/OrderedKeyMap";
import { stableStringify } from "../../Indexing/query/Cursor";
import { canonicalRelationName } from "../../Indexing/rel/relationIdentity";
import type { DocId } from "../../Indexing/Types";
import type { RelationshipMemberScope } from "./common/Types";
import { DataItemDBDriverConfig } from "./common/Types";
import type {
  ItemRelationshipInfo,
  ItemRelationshipInfoIdentifyingKeys,
} from "../../../common/ItemRelationshipInfoTypes";
import { InMemoryDataItemDBDriver } from "./InMemoryDataItemDBDriver";

const buildDefaultRelationshipId = (item: ItemRelationshipInfo): string => {
  const {
    fromTypeName,
    fromTypeFieldName,
    fromTypePrimaryFieldValue,
    toTypePrimaryFieldValue,
  } = item;

  return JSON.stringify([
    fromTypeName,
    fromTypeFieldName,
    fromTypePrimaryFieldValue,
    toTypePrimaryFieldValue,
  ]);
};

/**
 * Configuration for the in-memory relationship driver.
 */
export type InMemoryItemRelationshipDBDriverConfig = DataItemDBDriverConfig<
  ItemRelationshipInfo,
  ItemRelationshipInfoIdentifyingKeys.id
>;

/**
 * In-memory relationship driver using DataItem storage.
 */
export class InMemoryItemRelationshipDBDriver extends InMemoryDataItemDBDriver<
  ItemRelationshipInfo,
  ItemRelationshipInfoIdentifyingKeys.id
> {
  /** Ordinary native secondary maps over canonical records, not another graph. */
  readonly endpointRecords = new Map<
    string,
    OrderedKeyMap<string, ItemRelationshipInfo>
  >();
  /** Native query lookups hold authority references keyed by logical opposite ID. */
  readonly relationshipMembers = new Map<
    string,
    OrderedKeyMap<DocId, { id: DocId; recordId: string }>
  >();
  private memberScopeKey(scope: RelationshipMemberScope) {
    return JSON.stringify([
      canonicalRelationName(scope.fromTypeName, scope.fieldName),
      scope.toTypeName,
      scope.multiple,
      scope.direction,
      typeof scope.entityId,
      scope.entityId,
    ]);
  }
  private memberLocations(item: ItemRelationshipInfo) {
    const stored = item as ItemRelationshipInfo & {
      toTypeName?: string;
      multiple?: boolean;
    };
    if (
      typeof stored.toTypeName !== "string" ||
      typeof stored.multiple !== "boolean" ||
      !["string", "number"].includes(typeof item.fromTypePrimaryFieldValue) ||
      !["string", "number"].includes(typeof item.toTypePrimaryFieldValue)
    )
      return [];
    try {
      for (const value of [
        item.fromTypePrimaryFieldValue,
        item.toTypePrimaryFieldValue,
      ])
        buildIndexDocumentSortKey(
          normalizeDocId(value, "relationship endpoint"),
        );
      const scope = {
        fromTypeName: item.fromTypeName,
        fieldName: item.fromTypeFieldName,
        toTypeName: stored.toTypeName,
        multiple: stored.multiple,
      };
      return [
        {
          key: this.memberScopeKey({
            ...scope,
            direction: "out",
            entityId: item.fromTypePrimaryFieldValue,
          }),
          id: item.toTypePrimaryFieldValue,
        },
        {
          key: this.memberScopeKey({
            ...scope,
            direction: "in",
            entityId: item.toTypePrimaryFieldValue,
          }),
          id: item.fromTypePrimaryFieldValue,
        },
      ];
    } catch {
      return [];
    } // Ambiguous legacy authority has no valid scoped member lookup.
  }
  private endpointKeys(item: ItemRelationshipInfo) {
    const keys = [
      JSON.stringify([
        item.fromTypeName,
        typeof item.fromTypePrimaryFieldValue,
        item.fromTypePrimaryFieldValue,
      ]),
    ];
    const target = (item as ItemRelationshipInfo & { toTypeName?: string })
      .toTypeName;
    if (typeof target === "string")
      keys.push(
        JSON.stringify([
          target,
          typeof item.toTypePrimaryFieldValue,
          item.toTypePrimaryFieldValue,
        ]),
      );
    return [...new Set(keys)];
  }
  protected override onItemMutation(
    previous: ItemRelationshipInfo | undefined,
    next: ItemRelationshipInfo | undefined,
  ): void {
    if (previous)
      for (const key of this.endpointKeys(previous)) {
        const index = this.endpointRecords.get(key);
        index?.delete(previous.id);
        if (!index?.size) this.endpointRecords.delete(key);
      }
    if (previous)
      for (const { key, id } of this.memberLocations(previous)) {
        const index = this.relationshipMembers.get(key);
        if (index?.get(id)?.recordId === previous.id) index.delete(id);
        if (!index?.size) this.relationshipMembers.delete(key);
      }
    if (next)
      for (const { key, id } of this.memberLocations(next)) {
        const index =
          this.relationshipMembers.get(key) ??
          new OrderedKeyMap<DocId, { id: DocId; recordId: string }>();
        index.set(id, { id, recordId: next.id });
        this.relationshipMembers.set(key, index);
      }
    if (next)
      for (const key of this.endpointKeys(next)) {
        const index =
          this.endpointRecords.get(key) ??
          new OrderedKeyMap<string, ItemRelationshipInfo>();
        index.set(next.id, next);
        this.endpointRecords.set(key, index);
      }
  }
  /** Bounded origin/destination discovery; strongly hydrate actual current authority from the map. */
  listIncidentRelationships = async (
    endpoint: { typeName: string; id: string | number },
    options: { limit: number; after?: string },
  ) => {
    const key = JSON.stringify([
      endpoint.typeName,
      typeof endpoint.id,
      endpoint.id,
    ]);
    const page = this.endpointRecords
      .get(key)
      ?.page({ limit: options.limit, after: options.after });
    const items = (page?.values ?? []).flatMap((reference) => {
      const item = this.items.get(reference.id);
      return item && this.endpointKeys(item).includes(key) ? [{ ...item }] : [];
    });
    return {
      items,
      hasMore: page?.hasMore ?? false,
      lastId: page?.values.at(-1)?.id,
      evaluatedCount: page?.values.length ?? 0,
    };
  };
  /** Definition/direction scope is resolved before native opposite-ID seeking and canonical hydration. */
  listRelationshipMembers = async (
    scope: RelationshipMemberScope,
    options: { limit: number; after?: DocId },
  ) => {
    const key = this.memberScopeKey(scope);
    const page = this.relationshipMembers.get(key)?.page(options);
    const members = (page?.values ?? []).flatMap((reference) => {
      const item = this.items.get(reference.recordId);
      return item &&
        this.memberLocations(item).some(
          (location) => location.key === key && location.id === reference.id,
        )
        ? [{ id: reference.id, item: { ...item } }]
        : [];
    });
    return {
      members,
      hasMore: page?.hasMore ?? false,
      lastId: page?.values.at(-1)?.id,
      evaluatedCount: page?.values.length ?? 0,
    };
  };
  /** Missing/mismatched index references can only be restored from an unchanged canonical record. */
  inspectRelationshipEndpointIndex = async (
    item: ItemRelationshipInfo,
    repair = false,
  ) => {
    const current = this.items.get(item.id);
    if (!current || stableStringify(current) !== stableStringify(item))
      return { issues: [], repaired: false };
    const missing = this.endpointKeys(item).filter(
      (key) =>
        stableStringify(this.endpointRecords.get(key)?.get(item.id)) !==
        stableStringify(item),
    );
    const memberMissing = this.memberLocations(item).filter(
      ({ key, id }) =>
        this.relationshipMembers.get(key)?.get(id)?.recordId !== item.id,
    );
    if (repair && (missing.length || memberMissing.length)) {
      for (const { key, id } of memberMissing) {
        const index =
          this.relationshipMembers.get(key) ??
          new OrderedKeyMap<DocId, { id: DocId; recordId: string }>();
        index.set(id, { id, recordId: item.id });
        this.relationshipMembers.set(key, index);
      }
      for (const key of missing) {
        const index =
          this.endpointRecords.get(key) ??
          new OrderedKeyMap<string, ItemRelationshipInfo>();
        index.set(item.id, current);
        this.endpointRecords.set(key, index);
      }
    }
    return {
      issues:
        missing.length || memberMissing.length
          ? ["canonicalEndpointIndexMissing"]
          : [],
      repaired: repair && (missing.length > 0 || memberMissing.length > 0),
    };
  };

  /**
   * @param config Driver configuration for relationship items.
   */
  constructor(config: InMemoryItemRelationshipDBDriverConfig) {
    const generateUniqueIdentifier =
      config.generateUniqueIdentifier ?? buildDefaultRelationshipId;

    super({
      ...config,
      generateUniqueIdentifier,
    });
  }
}
