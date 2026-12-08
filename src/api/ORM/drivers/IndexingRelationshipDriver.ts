import {
  encodeRelationEntityId,
  decodeRelationEntityId,
} from "../../Indexing/rel/entityIdentity";
/**
 * @packageDocumentation
 *
 * Relationship driver that maps ORM relationship operations to the indexing
 * relational backends (memory, DynamoDB or S3).
 */
import {
  BaseItemRelationshipInfo,
  ItemRelationshipInfo,
  ItemRelationshipInfoIdentifyingKeys,
  ItemRelationshipInfoKeys,
  ItemRelationshipOriginItemInfo,
} from "../../../common/ItemRelationshipInfoTypes";
import {
  ListItemsResults,
  ListRelationshipsConfig,
} from "../../../common/SearchTypes";
import type {
  Edge,
  EdgeKey,
  RelationalBackend,
  RelationalQueryOptions,
} from "../../Indexing/rel/Types";

export type { RelationalBackend } from "../../Indexing/rel/Types";

/**
 * Configuration for the indexing relationship driver.
 */
export type IndexingRelationshipDriverConfig = {
  /**
   * Relational backend used for edge operations.
   */
  backend: RelationalBackend;
  /**
   * Resolver for relation name from type/field.
   */
  relationNameFor: (fromTypeName: string, fromTypeFieldName: string) => string;
};

const buildRelationshipId = (edgeKey: EdgeKey): string =>
  JSON.stringify([edgeKey.from, edgeKey.relation, edgeKey.to]);

/**
 * Adapter that stores relationships as directional edges via a relational backend.
 */
export class IndexingRelationshipDriver {
  /** @param config Generic relational backend and origin-field relation identity. */
  constructor(private readonly config: IndexingRelationshipDriverConfig) {}

  private buildEdgeKey(
    relationship: BaseItemRelationshipInfo,
    toTypeName: string,
  ): EdgeKey {
    const {
      fromTypeName,
      fromTypeFieldName,
      fromTypePrimaryFieldValue,
      toTypePrimaryFieldValue,
    } = relationship;
    const relation = this.config.relationNameFor(
      fromTypeName,
      fromTypeFieldName,
    );

    return {
      from: encodeRelationEntityId(fromTypeName, fromTypePrimaryFieldValue),
      to: encodeRelationEntityId(toTypeName, toTypePrimaryFieldValue),
      relation,
    };
  }

  private buildRelationshipInfo(
    edge: Edge,
    origin: ItemRelationshipOriginItemInfo,
    toTypeName: string,
  ): ItemRelationshipInfo {
    const { fromTypeName, fromTypeFieldName } = origin;
    const fromTypePrimaryFieldValue = decodeRelationEntityId(
      fromTypeName,
      edge.key.from,
    );
    const toTypePrimaryFieldValue = decodeRelationEntityId(
      toTypeName,
      edge.key.to,
    );

    return {
      [ItemRelationshipInfoIdentifyingKeys.id]: buildRelationshipId(edge.key),
      [ItemRelationshipInfoKeys.fromTypeName]: fromTypeName,
      [ItemRelationshipInfoKeys.fromTypeFieldName]: fromTypeFieldName,
      [ItemRelationshipInfoKeys.fromTypePrimaryFieldValue]:
        fromTypePrimaryFieldValue,
      [ItemRelationshipInfoKeys.toTypePrimaryFieldValue]:
        toTypePrimaryFieldValue,
    };
  }

  /**
   * Create a relationship via the relational backend.
   * @returns Promise resolved once the relationship is stored.
   */
  async createRelationship(
    /**
     * Relationship info to create.
     */
    relationship: BaseItemRelationshipInfo,
    /**
     * Target type name for the relationship.
     */
    toTypeName: string,
    /**
     * When true, remove existing outgoing edges before inserting.
     */
    ensureSingle: boolean,
  ): Promise<void> {
    const edgeKey = this.buildEdgeKey(relationship, toTypeName);

    await this.config.backend.putEdge(
      { key: edgeKey },
      { single: ensureSingle },
    );
  }

  /**
   * Delete a relationship via the relational backend.
   * @returns Promise resolved once the relationship is removed.
   */
  async deleteRelationship(
    /**
     * Relationship info to delete.
     */
    relationship: BaseItemRelationshipInfo,
    /**
     * Target type name for the relationship.
     */
    toTypeName: string,
  ): Promise<void> {
    const edgeKey = this.buildEdgeKey(relationship, toTypeName);
    await this.config.backend.removeEdge(edgeKey);
  }

  /**
   * List relationships via the relational backend.
   * @returns List results with items and cursor.
   */
  async listRelationships(
    /**
     * Relationship list configuration and origin.
     */
    config: ListRelationshipsConfig,
    /**
     * Target type name for the relationship.
     */
    toTypeName: string,
    single?: boolean,
  ): Promise<ListItemsResults<ItemRelationshipInfo>> {
    const { relationshipItemOrigin, itemsPerPage, cursor } = config;
    const { fromTypeName, fromTypeFieldName, fromTypePrimaryFieldValue } =
      relationshipItemOrigin;
    const relation = this.config.relationNameFor(
      fromTypeName,
      fromTypeFieldName,
    );
    const fromId = encodeRelationEntityId(
      fromTypeName,
      fromTypePrimaryFieldValue,
    );
    const options: RelationalQueryOptions = {
      limit: itemsPerPage,
      single,
      cursor,
    };
    const page = await this.config.backend.getOutgoing(
      fromId,
      relation,
      options,
    );
    const items = page.edges.flatMap((edge) => {
      try {
        const target = decodeRelationEntityId(toTypeName, edge.key.to);
        if (
          encodeRelationEntityId(toTypeName, target) !== edge.key.to ||
          edge.key.from !== fromId
        )
          return [];
        return [
          this.buildRelationshipInfo(edge, relationshipItemOrigin, toTypeName),
        ];
      } catch (error: any) {
        if (error?.message?.startsWith("INVALID_RELATION_ENTITY")) return [];
        throw error;
      }
    });

    return {
      items,
      cursor: page.nextCursor,
    };
  }
}
