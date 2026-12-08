import { stableStringify } from "../query/Cursor";
import { compareDocId } from "../docId";
/** Durable relationship authority and derived directional mirrors, shared by all drivers. */
import { encodeRelationalCursor, decodeRelationalCursor } from "./Cursor";
import type {
  Direction,
  Edge,
  EdgeKey,
  EdgePage,
  RelationalBackend,
  RelationalQueryOptions,
} from "./Types";

/** One key in the existing relationship record family. State slots serialize mutations. */
export type RelationalStorageKey = {
  entityId: string;
  relation: string;
  direction: Direction | "state";
  otherId: string;
};
/** Versioned authority or mirror. Tombstones retain versions to prevent ABA races. */
export type RelationalStorageRecord<T = Record<string, unknown>> =
  RelationalStorageKey & {
    version: number;
    active: boolean;
    from: string;
    to: string;
    single: boolean;
    authorityVersion: number;
    /** Stable opaque maintenance identity for malformed/unversioned artifacts; never authority. */
    diagnosticId?: string;
    metadata?: T;
  };
/** One bounded physical page, including tombstones and rejected records. */
export type RelationalStoragePage<T = Record<string, unknown>> = {
  records: RelationalStorageRecord<T>[];
  cursor?: string;
  evaluatedCount?: number;
  /** Last evaluated entity, including a row concurrently removed during hydration. */
  lastId?: string;
  readCount?: number;
};
/** Storage IO only. Reads must be strong; CAS must fail rather than overwrite a different version. */
export type RelationalIndexStorage<T = Record<string, unknown>> = {
  /** Optional strongly consistent batched reads; aligned results and actual read accounting. */
  getMany?(keys: RelationalStorageKey[]):
    | Promise<{
        records: (RelationalStorageRecord<T> | undefined)[];
        readCount: number;
      }>
    | {
        records: (RelationalStorageRecord<T> | undefined)[];
        readCount: number;
      };
  get(
    key: RelationalStorageKey,
  ):
    | Promise<RelationalStorageRecord<T> | undefined>
    | RelationalStorageRecord<T>
    | undefined;
  compareExchange(
    record: RelationalStorageRecord<T>,
    expectedVersion?: number,
  ): Promise<boolean> | boolean;
  query(
    key: Omit<RelationalStorageKey, "otherId"> & {
      limit: number;
      after?: string;
    },
  ): Promise<RelationalStoragePage<T>> | RelationalStoragePage<T>;
  list(options: {
    limit: number;
    cursor?: string;
  }): Promise<RelationalStoragePage<T>> | RelationalStoragePage<T>;
};
/** Resolve an authority slot; single-valued fields have one slot regardless of target. */
export const relationAuthorityKey = (
  key: EdgeKey,
  single: boolean,
): RelationalStorageKey => ({
  entityId: key.from,
  relation: key.relation,
  direction: "state",
  otherId: single ? "" : key.to,
});
/** Reconstruct the logical edge of any stored record. */
export const relationalRecordEdge = <T>(
  record: RelationalStorageRecord<T>,
): Edge<T> => ({
  key: { from: record.from, to: record.to, relation: record.relation },
  ...(record.metadata === undefined ? {} : { metadata: record.metadata }),
});
const mirrorKeys = (key: EdgeKey): RelationalStorageKey[] => [
  {
    entityId: key.from,
    relation: key.relation,
    direction: "out",
    otherId: key.to,
  },
  {
    entityId: key.to,
    relation: key.relation,
    direction: "in",
    otherId: key.from,
  },
];
/** A record must agree with its semantic key and complete authority identity. */
const coherentRecord = <T>(
  record: RelationalStorageRecord<T> | undefined,
): record is RelationalStorageRecord<T> => {
  if (
    !record ||
    typeof record.from !== "string" ||
    typeof record.to !== "string" ||
    typeof record.relation !== "string" ||
    typeof record.single !== "boolean" ||
    typeof record.active !== "boolean" ||
    !Number.isSafeInteger(record.version) ||
    record.version < 1
  )
    return false;
  if (record.direction === "state")
    return (
      record.entityId === record.from &&
      record.otherId === (record.single ? "" : record.to)
    );
  return (
    Number.isSafeInteger(record.authorityVersion) &&
    record.authorityVersion > 0 &&
    (record.direction === "out"
      ? record.entityId === record.from && record.otherId === record.to
      : record.direction === "in" &&
        record.entityId === record.to &&
        record.otherId === record.from)
  );
};

const sameAuthority = <T>(
  a: RelationalStorageRecord<T> | undefined,
  b: RelationalStorageRecord<T>,
) =>
  coherentRecord(a) &&
  coherentRecord(b) &&
  a.active &&
  a.relation === b.relation &&
  a.version === b.authorityVersion &&
  a.from === b.from &&
  a.to === b.to &&
  a.single === b.single &&
  stableStringify(a.metadata) === stableStringify(b.metadata);

const nextVersion = (version = 0): number => {
  if (
    !Number.isSafeInteger(version) ||
    version < 0 ||
    version >= Number.MAX_SAFE_INTEGER
  )
    throw new Error("RELATIONSHIP_VERSION_EXHAUSTED");
  return version + 1;
};
const assertEdgeKey = (key: EdgeKey): void => {
  for (const value of [key?.from, key?.to, key?.relation]) {
    if (typeof value !== "string" || !value.length)
      throw new Error("INVALID_RELATIONSHIP_IDENTITY");
    try {
      encodeURIComponent(value);
    } catch {
      throw new Error("INVALID_RELATIONSHIP_IDENTITY");
    }
  }
};

/** Shared mutation, membership and maintenance semantics. No storage-specific strategy. */
export class RelationalIndexBackend<
  T = Record<string, unknown>,
> implements RelationalBackend<T> {
  constructor(readonly storage: RelationalIndexStorage<T>) {}

  /** Commit intent before mirrors. A failed mirror write is recoverable from authority. */
  async putEdge(
    edge: Edge<T>,
    options: { single?: boolean } = {},
  ): Promise<void> {
    assertEdgeKey(edge.key);
    const single = options.single === true,
      key = relationAuthorityKey(edge.key, single);
    const previous = await this.storage.get(key);
    const unchanged =
      previous?.active &&
      previous.to === edge.key.to &&
      stableStringify(previous.metadata) === stableStringify(edge.metadata);
    const state: RelationalStorageRecord<T> = unchanged
      ? previous
      : {
          ...key,
          from: edge.key.from,
          to: edge.key.to,
          single,
          version: nextVersion(previous?.version),
          authorityVersion: 0,
          active: true,
          ...(edge.metadata === undefined ? {} : { metadata: edge.metadata }),
        };
    if (
      !unchanged &&
      !(await this.storage.compareExchange(state, previous?.version))
    )
      throw new Error("RELATIONSHIP_CONCURRENT_MUTATION");
    if (!(await this.repairRecord(state)))
      throw new Error("RELATIONSHIP_CONCURRENT_MUTATION");
    if (previous?.active && previous.to !== state.to) {
      for (const oldKey of mirrorKeys(relationalRecordEdge(previous).key)) {
        const old = await this.storage.get(oldKey);
        if (old) await this.repairRecord(old);
      }
    }
  }

  /** Tombstone authority first; stale or delayed mirror writes cannot restore membership. */
  async removeEdge(key: EdgeKey): Promise<void> {
    assertEdgeKey(key);
    for (const single of [false, true]) {
      const slot = relationAuthorityKey(key, single),
        state = await this.storage.get(slot);
      if (state?.active && state.to === key.to) {
        if (
          !(await this.storage.compareExchange(
            { ...state, version: nextVersion(state.version), active: false },
            state.version,
          ))
        )
          throw new Error("RELATIONSHIP_CONCURRENT_MUTATION");
      }
    }
    for (const mirrorKey of mirrorKeys(key)) {
      const row = await this.storage.get(mirrorKey);
      if (row) await this.repairRecord(row);
    }
  }

  /** Strong exact membership from authority, independent of mirror availability. */
  async hasEdge(
    key: EdgeKey,
    options: { single?: boolean } = {},
  ): Promise<boolean> {
    return (await this.hasEdges([key], options))[0];
  }

  private async readMany(keys: RelationalStorageKey[]) {
    const identity = (key: RelationalStorageKey) =>
      JSON.stringify([key.entityId, key.relation, key.direction, key.otherId]);
    const unique = [
      ...new Map(keys.map((key) => [identity(key), key])).values(),
    ];
    const result = this.storage.getMany
      ? await this.storage.getMany(unique)
      : {
          records: await Promise.all(
            unique.map((key) => this.storage.get(key)),
          ),
          readCount: unique.length,
        };
    const byKey = new Map(
      unique.map((key, i) => [identity(key), result.records[i]]),
    );
    return {
      records: keys.map((key) => byKey.get(identity(key))),
      readCount: result.readCount,
    };
  }

  /** Bounded exact batch membership; native drivers use strong batch IO when available. */
  async hasEdges(
    keys: EdgeKey[],
    options: { single?: boolean; onRead?: (count: number) => void } = {},
  ): Promise<boolean[]> {
    keys.forEach(assertEdgeKey);
    if (keys.length > 1000)
      throw new Error("RELATIONSHIP_MEMBERSHIP_BATCH_TOO_LARGE");
    const modes =
      options.single === undefined ? [false, true] : [options.single];
    const result = await this.readMany(
      keys.flatMap((key) =>
        modes.map((single) => relationAuthorityKey(key, single)),
      ),
    );
    options.onRead?.(result.readCount);
    return keys.map((key, i) =>
      modes.some((_, j) => {
        const state = result.records[i * modes.length + j];
        return (
          coherentRecord(state) &&
          state.active &&
          state.relation === key.relation &&
          state.from === key.from &&
          state.to === key.to
        );
      }),
    );
  }

  /** Inspect one record without treating a surviving mirror as authoritative. */
  async inspectRecord(record: RelationalStorageRecord<T>): Promise<string[]> {
    if (!coherentRecord(record)) return ["malformedRelationshipRecord"];
    if (record.direction === "state") {
      if (!record.active) return [];
      const issues: string[] = [];
      for (const key of mirrorKeys(relationalRecordEdge(record).key)) {
        const mirror = await this.storage.get(key);
        if (!mirror?.active) issues.push(`${key.direction}MirrorMissing`);
        else if (!sameAuthority(record, mirror))
          issues.push(`${key.direction}MirrorMismatch`);
      }
      return issues;
    }
    if (!record.active) return [];
    const state = await this.storage.get(
      relationAuthorityKey(relationalRecordEdge(record).key, record.single),
    );
    if (!state) return ["ambiguousAuthorityMissing"];
    return sameAuthority(state, record) ? [] : ["staleMirror"];
  }

  /** Repair only current observed versions. Never synthesize authority from a mirror. */
  async repairRecord(observed: RelationalStorageRecord<T>): Promise<boolean> {
    const current = await this.storage.get(observed);
    if (!coherentRecord(current) || current.version !== observed.version)
      return false;
    if (current.direction === "state") {
      if (!current.active) return false;
      for (const key of mirrorKeys(relationalRecordEdge(current).key)) {
        const mirror = await this.storage.get(key);
        const state = await this.storage.get(current);
        if (!state?.active || state.version !== current.version) return false;
        if (mirror?.active && sameAuthority(current, mirror)) continue;
        if (
          !(await this.storage.compareExchange(
            {
              ...current,
              ...key,
              version: nextVersion(mirror?.version),
              authorityVersion: current.version,
            },
            mirror?.version,
          ))
        )
          return false;
      }
      return (await this.storage.get(current))?.version === current.version;
    }
    if (!current.active) return true;
    const state = await this.storage.get(
      relationAuthorityKey(relationalRecordEdge(current).key, current.single),
    );
    if (!state || sameAuthority(state, current)) return false;
    return this.storage.compareExchange(
      { ...current, active: false, version: nextVersion(current.version) },
      current.version,
    );
  }

  /** Invalidate exactly the observed authority; callers must first strongly verify canonical evidence. */
  async invalidateRecord(
    observed: RelationalStorageRecord<T>,
  ): Promise<boolean> {
    if (
      !coherentRecord(observed) ||
      observed.direction !== "state" ||
      !observed.active
    )
      return false;
    const changed = await this.storage.compareExchange(
      { ...observed, active: false, version: nextVersion(observed.version) },
      observed.version,
    );
    if (changed)
      for (const key of mirrorKeys(relationalRecordEdge(observed).key)) {
        const mirror = await this.storage.get(key);
        if (mirror) await this.repairRecord(mirror);
      }
    return changed;
  }

  /** Strong record read for maintenance revalidation. */
  readRecord(key: RelationalStorageKey) {
    return this.storage.get(key);
  }

  /** Bounded family enumeration also includes authority, tombstones and ambiguous legacy mirrors. */
  listRecords(options: {
    limit: number;
    cursor?: string;
  }): Promise<RelationalStoragePage<T>> | RelationalStoragePage<T> {
    return this.storage.list(options);
  }

  private async getDirectional(
    entityId: string,
    relation: string,
    direction: Direction,
    options: RelationalQueryOptions = {},
  ): Promise<EdgePage<T>> {
    assertEdgeKey({ from: entityId, to: entityId, relation });
    if (
      options.limit !== undefined &&
      (!Number.isSafeInteger(options.limit) ||
        options.limit < 1 ||
        options.limit > 1000)
    )
      throw new Error("INVALID_RELATIONSHIP_LIMIT");
    const scope = JSON.stringify([entityId, relation, direction]);
    const after =
      decodeRelationalCursor(options.cursor, scope)?.lastId ?? options.after;
    const limit = Math.max(1, Math.min(1000, options.limit ?? 100));
    const page = await this.storage.query({
      entityId,
      relation,
      direction,
      limit,
      after,
    });
    const rows = page.records.filter(
      (record) =>
        coherentRecord(record) &&
        record.active &&
        (options.single === undefined || record.single === options.single),
    );
    const states = await this.readMany(
      rows.map((record) =>
        relationAuthorityKey(relationalRecordEdge(record).key, record.single),
      ),
    );
    const readCount = (page.readCount ?? 1) + states.readCount;
    const edges: Edge<T>[] = rows.flatMap((record, i) =>
      sameAuthority(states.records[i], record)
        ? [relationalRecordEdge(states.records[i]!)]
        : [],
    );
    const last = page.lastId ?? page.records.at(-1)?.otherId;
    if (
      page.cursor &&
      (last === undefined ||
        (after !== undefined && compareDocId(last, after) <= 0))
    )
      throw new Error("RELATIONSHIP_NON_ADVANCING_SOURCE");
    return {
      edges,
      readCount,
      evaluatedCount: page.evaluatedCount ?? page.records.length,
      nextCursor:
        page.cursor && last !== undefined
          ? encodeRelationalCursor({ lastId: last, scope })
          : undefined,
    };
  }
  getOutgoing(
    fromId: string,
    relation: string,
    options?: RelationalQueryOptions,
  ) {
    return this.getDirectional(fromId, relation, "out", options);
  }
  getIncoming(
    toId: string,
    relation: string,
    options?: RelationalQueryOptions,
  ) {
    return this.getDirectional(toId, relation, "in", options);
  }
}
