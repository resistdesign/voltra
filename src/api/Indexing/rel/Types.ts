import type {
  RelationalStorageKey,
  RelationalStorageRecord,
  RelationalStoragePage,
} from "./RelationalIndexBackend";
/**
 * @packageDocumentation
 *
 * Shared types for relational indexing and handler interfaces.
 */
/**
 * Edge traversal direction.
 */
export type Direction = "out" | "in";

/**
 * Key identifying a relation between two entities.
 */
export type EdgeKey = {
  /**
   * Source entity id.
   */
  from: string;
  /**
   * Target entity id.
   */
  to: string;
  /**
   * Relation name.
   */
  relation: string;
};

/**
 * Edge connecting two entities with optional metadata.
 */
export type Edge<TMetadata = Record<string, unknown>> = {
  /**
   * Edge key describing the relation.
   */
  key: EdgeKey;
  /**
   * Optional metadata stored with the edge.
   */
  metadata?: TMetadata;
};

/**
 * Page of edges returned from a query.
 */
export type EdgePage<TMetadata = Record<string, unknown>> = {
  /**
   * Returned edges for the page.
   */
  edges: Array<Edge<TMetadata>>;
  /**
   * Cursor string for the next page, if more results exist.
   */
  nextCursor?: string;
  /** Physical records examined, including stale mirrors and tombstones. */
  evaluatedCount?: number;
  /** Conservative native IO count, including authority validation. */
  readCount?: number;
};

/**
 * Paging options for relational queries.
 */
export type RelationalQueryOptions = {
  /**
   * Maximum records to examine for a raw edge page. Ineligible mirrors may leave it short.
   */
  limit?: number;
  /**
   * Optional cursor string for pagination.
   */
  cursor?: string;
  /** Exclusive opposite-entity logical position. */
  after?: string;
  /** Current schema cardinality; mismatched old-mode mirrors are ineligible. */
  single?: boolean;
};

/**
 * Storage-neutral relational behavior consumed by ORM and handlers.
 */
export type RelationalBackend<TMetadata = Record<string, unknown>> = {
  /** Bounded native maintenance family enumeration, including authority and tombstones. */
  listRecords?(options: {
    limit: number;
    cursor?: string;
  }):
    | Promise<RelationalStoragePage<TMetadata>>
    | RelationalStoragePage<TMetadata>;
  /** Strong observed record read. */
  readRecord?(
    key: RelationalStorageKey,
  ):
    | Promise<RelationalStorageRecord<TMetadata> | undefined>
    | RelationalStorageRecord<TMetadata>
    | undefined;
  /** Inspect authority/mirror agreement without inventing intent. */
  inspectRecord?(record: RelationalStorageRecord<TMetadata>): Promise<string[]>;
  /** CAS repair from independent authority only. */
  repairRecord?(record: RelationalStorageRecord<TMetadata>): Promise<boolean>;
  /** CAS tombstone of an observed invalid authority. */
  invalidateRecord?(
    record: RelationalStorageRecord<TMetadata>,
  ): Promise<boolean>;
  putEdge(
    edge: Edge<TMetadata>,
    options?: { single?: boolean },
  ):
    | Promise<RelationalStorageRecord<TMetadata>>
    | RelationalStorageRecord<TMetadata>;
  /** Cancel exactly an observed pending publication, retaining any committed intent. */
  cancelPending?(record: RelationalStorageRecord<TMetadata>): Promise<boolean>;
  /** One physical batch of endpoint discovery and guarded invalidation. Continue to cursor exhaustion. */
  cleanupEndpointPage?(
    entityId: string,
    options: { limit: number; cursor?: string },
  ): Promise<{
    cursor?: string;
    evaluatedCount: number;
    invalidatedCount: number;
  }>;
  /** Strong exact authority membership. */
  hasEdge(
    key: EdgeKey,
    options?: { single?: boolean },
  ): Promise<boolean> | boolean;
  /** Exact batch membership with actual native-read accounting. */
  hasEdges?(
    keys: EdgeKey[],
    options?: { single?: boolean; onRead?: (count: number) => void },
  ): Promise<boolean[]>;
  removeEdge(key: EdgeKey): Promise<void> | void;
  getOutgoing(
    fromId: string,
    relation: string,
    options?: RelationalQueryOptions,
  ): Promise<EdgePage<TMetadata>> | EdgePage<TMetadata>;
  getIncoming(
    toId: string,
    relation: string,
    options?: RelationalQueryOptions,
  ): Promise<EdgePage<TMetadata>> | EdgePage<TMetadata>;
};
