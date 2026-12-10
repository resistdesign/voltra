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
  direction: Direction | "state" | "locator";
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
    /** Committed intent revision for state; referenced intent revision for derived records. */
    authorityVersion: number;
    /** One CAS-reserved publication. This is mutation lifecycle evidence, never query state. */
    pending?: { to: string; revision: number; metadata?: T };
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
    expectedAuthorityVersion?: number,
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
  otherId: JSON.stringify([key.relation, single ? "" : key.to]),
});
/** Reverse endpoint discovery identifies an exact authority slot, never a second authority. */
export const relationLocatorKey = (
  key: EdgeKey,
  single: boolean,
): RelationalStorageKey => ({
  entityId: key.to,
  relation: key.relation,
  direction: "locator",
  otherId: JSON.stringify([
    key.from,
    relationAuthorityKey(key, single).otherId,
  ]),
});
const locatorNeeded = <T>(
  state: RelationalStorageRecord<T> | undefined,
  to: string,
) => !!state && ((state.active && state.to === to) || state.pending?.to === to);
const locatorRevision = <T>(state: RelationalStorageRecord<T>, to: string) =>
  state.pending?.to === to ? state.pending.revision : state.authorityVersion;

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
      record.otherId ===
        relationAuthorityKey(relationalRecordEdge(record).key, record.single)
          .otherId &&
      Number.isSafeInteger(record.authorityVersion) &&
      record.authorityVersion >= 0 &&
      (!record.active || record.authorityVersion > 0) &&
      (!record.pending ||
        (typeof record.pending.to === "string" &&
          record.pending.revision === record.version + 1))
    );
  if (record.direction === "locator")
    return (
      record.entityId === record.to &&
      record.otherId ===
        relationLocatorKey(relationalRecordEdge(record).key, record.single)
          .otherId &&
      Number.isSafeInteger(record.authorityVersion) &&
      record.authorityVersion > 0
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
  a.authorityVersion === b.authorityVersion &&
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
const RELATIONSHIP_STORAGE_BATCH_SIZE = 100;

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

  /** Reserve intent, establish reverse discovery, then publish against the exact reservation. */
  async putEdge(
    edge: Edge<T>,
    options: { single?: boolean } = {},
  ): Promise<RelationalStorageRecord<T>> {
    assertEdgeKey(edge.key);
    const single = options.single === true,
      key = relationAuthorityKey(edge.key, single);
    const previous = await this.storage.get(key);
    if (previous && !coherentRecord(previous))
      throw new Error("RELATIONSHIP_AUTHORITY_INVALID");
    const sameIntent =
      previous?.active &&
      previous.to === edge.key.to &&
      stableStringify(previous.metadata) === stableStringify(edge.metadata);
    if (sameIntent && !previous.pending) {
      if (!(await this.repairRecord(previous)))
        throw new Error("RELATIONSHIP_CONCURRENT_MUTATION");
      return previous;
    }
    const sameReservation =
      previous?.pending?.to === edge.key.to &&
      stableStringify(previous.pending.metadata) ===
        stableStringify(edge.metadata);
    const reserved: RelationalStorageRecord<T> = sameReservation
      ? previous!
      : {
          ...(previous ?? {
            ...key,
            from: edge.key.from,
            to: edge.key.to,
            single,
            active: false,
            authorityVersion: 0,
          }),
          version: nextVersion(previous?.version),
          pending: {
            to: edge.key.to,
            revision: nextVersion(nextVersion(previous?.version)),
            ...(edge.metadata === undefined ? {} : { metadata: edge.metadata }),
          },
        };
    if (
      !sameReservation &&
      !(await this.storage.compareExchange(reserved, previous?.version))
    )
      throw new Error("RELATIONSHIP_CONCURRENT_MUTATION");
    await this.ensureLocator(
      reserved,
      reserved.pending!.to,
      reserved.pending!.revision,
      true,
    );
    const { pending, ...base } = reserved;
    const { metadata: _old, ...withoutMetadata } = base;
    const committed: RelationalStorageRecord<T> = {
      ...withoutMetadata,
      to: pending!.to,
      version: pending!.revision,
      authorityVersion: pending!.revision,
      active: true,
      ...(pending!.metadata === undefined
        ? {}
        : { metadata: pending!.metadata }),
    };
    if (!(await this.storage.compareExchange(committed, reserved.version)))
      throw new Error("RELATIONSHIP_CONCURRENT_MUTATION");
    if (!(await this.repairRecord(committed)))
      throw new Error("RELATIONSHIP_CONCURRENT_MUTATION");
    if (previous?.active && previous.to !== committed.to) {
      for (const oldKey of [
        ...mirrorKeys(relationalRecordEdge(previous).key),
        relationLocatorKey(relationalRecordEdge(previous).key, single),
      ]) {
        const old = await this.storage.get(oldKey);
        if (old) await this.repairRecord(old);
      }
    }
    return committed;
  }

  /** Locator CAS is mandatory during publication, even when an old locator has identical contents. */
  private async ensureLocator(
    state: RelationalStorageRecord<T>,
    to: string,
    revision: number,
    publication = false,
  ): Promise<boolean> {
    const edge = { ...relationalRecordEdge(state).key, to },
      key = relationLocatorKey(edge, state.single);
    const previous = await this.storage.get(key);
    if (
      !publication &&
      coherentRecord(previous) &&
      previous.active &&
      previous.to === to &&
      previous.relation === state.relation &&
      previous.authorityVersion === revision &&
      previous.from === state.from &&
      previous.single === state.single
    )
      return true;
    const fresh = await this.storage.get(state);
    if (
      !fresh ||
      fresh.version !== state.version ||
      !locatorNeeded(fresh, to)
    ) {
      if (publication) throw new Error("RELATIONSHIP_CONCURRENT_MUTATION");
      return false;
    }
    const locator: RelationalStorageRecord<T> = {
      ...key,
      from: state.from,
      to,
      single: state.single,
      version: nextVersion(previous?.version),
      authorityVersion: revision,
      active: true,
    };
    const changed = await this.storage.compareExchange(
      locator,
      previous?.version,
      previous?.authorityVersion,
    );
    if (!changed && publication)
      throw new Error("RELATIONSHIP_CONCURRENT_MUTATION");
    return changed;
  }

  /** Explicit deletion resolves current slots and invalidates only the matching target or reservation. */
  async removeEdge(key: EdgeKey): Promise<void> {
    assertEdgeKey(key);
    for (const single of [false, true]) {
      const state = await this.storage.get(relationAuthorityKey(key, single));
      if (!state) continue;
      if (!coherentRecord(state))
        throw new Error("RELATIONSHIP_AUTHORITY_INVALID");
      if (
        (state.active && state.to === key.to) ||
        state.pending?.to === key.to
      ) {
        if (!(await this.invalidateIncident(state, key.to, false)))
          throw new Error("RELATIONSHIP_CONCURRENT_MUTATION");
      } else if (!state.active && !state.pending && state.to === key.to)
        await this.repairRecord(state);
    }
    for (const mirrorKey of [
      ...mirrorKeys(key),
      relationLocatorKey(key, false),
      relationLocatorKey(key, true),
    ]) {
      const row = await this.storage.get(mirrorKey);
      if (row) await this.repairRecord(row);
    }
  }

  /** Cancel a reservation without disturbing an independently committed target. */
  async cancelPending(observed: RelationalStorageRecord<T>): Promise<boolean> {
    if (
      !coherentRecord(observed) ||
      observed.direction !== "state" ||
      !observed.pending
    )
      return false;
    const { pending, ...base } = observed;
    return this.storage.compareExchange(
      { ...base, version: nextVersion(observed.version) },
      observed.version,
    );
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
    if (result.records.length !== unique.length)
      throw new Error("RELATIONSHIP_INVALID_MEMBERSHIP_BATCH");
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
    const modes =
      options.single === undefined ? [false, true] : [options.single];
    const size = Math.floor(RELATIONSHIP_STORAGE_BATCH_SIZE / modes.length);
    const matches: boolean[] = [];
    for (let start = 0; start < keys.length; start += size) {
      const batch = keys.slice(start, start + size);
      const result = await this.readMany(
        batch.flatMap((key) =>
          modes.map((single) => relationAuthorityKey(key, single)),
        ),
      );
      options.onRead?.(result.readCount);
      for (const [index, key] of batch.entries()) {
        matches.push(
          modes.some((_, mode) => {
            const state = result.records[index * modes.length + mode];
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
    }
    return matches;
  }

  /** Inspect independent authority, query mirrors, and conservative reverse locators. */
  async inspectRecord(record: RelationalStorageRecord<T>): Promise<string[]> {
    if (!coherentRecord(record)) return ["malformedRelationshipRecord"];
    if (record.direction === "state") {
      const issues = record.pending ? ["pendingPublication"] : [];
      if (record.pending) {
        const pointer = await this.storage.get(
          relationLocatorKey(
            { ...relationalRecordEdge(record).key, to: record.pending.to },
            record.single,
          ),
        );
        if (
          !coherentRecord(pointer) ||
          !pointer.active ||
          pointer.authorityVersion !== record.pending.revision
        )
          issues.push("pendingAuthorityLocatorMissing");
      }
      if (record.active) {
        const locator = await this.storage.get(
          relationLocatorKey(relationalRecordEdge(record).key, record.single),
        );
        if (!locator?.active) issues.push("authorityLocatorMissing");
        else if (
          !coherentRecord(locator) ||
          locator.authorityVersion !== locatorRevision(record, record.to)
        )
          issues.push("authorityLocatorMismatch");
        for (const key of mirrorKeys(relationalRecordEdge(record).key)) {
          const mirror = await this.storage.get(key);
          if (!mirror?.active) issues.push(`${key.direction}MirrorMissing`);
          else if (!sameAuthority(record, mirror))
            issues.push(`${key.direction}MirrorMismatch`);
        }
      }
      return issues;
    }
    if (!record.active) return [];
    const state = await this.storage.get(
      relationAuthorityKey(relationalRecordEdge(record).key, record.single),
    );
    if (record.direction === "locator") {
      if (!state) return ["orphanAuthorityLocator"];
      if (!coherentRecord(state)) return ["ambiguousAuthorityLocator"];
      if (!locatorNeeded(state, record.to)) return ["staleAuthorityLocator"];
      return record.authorityVersion === locatorRevision(state, record.to)
        ? []
        : ["authorityLocatorMismatch"];
    }
    if (!state) return ["ambiguousAuthorityMissing"];
    return sameAuthority(state, record) ? [] : ["staleMirror"];
  }

  /** Locator-first observation + strong authority read + locator CAS fences every publisher. */
  async repairRecord(observed: RelationalStorageRecord<T>): Promise<boolean> {
    const current = await this.storage.get(observed);
    if (
      !coherentRecord(current) ||
      current.version !== observed.version ||
      (current.direction !== "state" &&
        current.authorityVersion !== observed.authorityVersion)
    )
      return false;
    if (current.direction === "locator") {
      if (!current.active) return true;
      const state = await this.storage.get(
        relationAuthorityKey(relationalRecordEdge(current).key, current.single),
      );
      if (state && !coherentRecord(state)) return false;
      if (locatorNeeded(state, current.to)) {
        if (current.authorityVersion === locatorRevision(state!, current.to))
          return false;
        return this.storage.compareExchange(
          {
            ...current,
            version: nextVersion(current.version),
            authorityVersion: locatorRevision(state!, current.to),
          },
          current.version,
          current.authorityVersion,
        );
      }
      return this.storage.compareExchange(
        { ...current, version: nextVersion(current.version), active: false },
        current.version,
        current.authorityVersion,
      );
    }
    if (current.direction === "state") {
      if (
        current.pending &&
        !(await this.ensureLocator(
          current,
          current.pending.to,
          current.pending.revision,
        ))
      )
        return false;
      if (current.active) {
        if (
          !(await this.ensureLocator(
            current,
            current.to,
            locatorRevision(current, current.to),
          ))
        )
          return false;
        for (const key of mirrorKeys(relationalRecordEdge(current).key)) {
          const mirror = await this.storage.get(key),
            state = await this.storage.get(current);
          if (!state || state.version !== current.version || !state.active)
            return false;
          if (mirror?.active && sameAuthority(current, mirror)) continue;
          const { pending, ...committed } = current;
          if (
            !(await this.storage.compareExchange(
              {
                ...committed,
                ...key,
                version: nextVersion(mirror?.version),
                authorityVersion: current.authorityVersion,
              },
              mirror?.version,
              mirror?.authorityVersion,
            ))
          )
            return false;
        }
      } else {
        for (const key of [
          ...mirrorKeys(relationalRecordEdge(current).key),
          relationLocatorKey(relationalRecordEdge(current).key, current.single),
        ]) {
          const row = await this.storage.get(key);
          if (row?.active && !(await this.repairRecord(row))) return false;
        }
      }
      return (
        !current.pending &&
        (await this.storage.get(current))?.version === current.version
      );
    }
    if (!current.active) return true;
    const state = await this.storage.get(
      relationAuthorityKey(relationalRecordEdge(current).key, current.single),
    );
    if (!state || sameAuthority(state, current)) return false;
    return this.storage.compareExchange(
      { ...current, active: false, version: nextVersion(current.version) },
      current.version,
      current.authorityVersion,
    );
  }

  /** Exact observed revision invalidation, including reservations; never follows a replacement slot blindly. */
  async invalidateRecord(
    observed: RelationalStorageRecord<T>,
  ): Promise<boolean> {
    if (
      !coherentRecord(observed) ||
      observed.direction !== "state" ||
      (!observed.active && !observed.pending)
    )
      return false;
    const { pending, ...base } = observed;
    const changed = await this.storage.compareExchange(
      { ...base, active: false, version: nextVersion(observed.version) },
      observed.version,
    );
    if (changed) {
      const inactive = {
        ...base,
        active: false,
        version: nextVersion(observed.version),
      };
      await this.repairRecord(inactive);
      if (pending && pending.to !== base.to) {
        const locator = await this.storage.get(
          relationLocatorKey(
            { ...relationalRecordEdge(base).key, to: pending.to },
            base.single,
          ),
        );
        if (locator) await this.repairRecord(locator);
      }
    }
    return changed;
  }

  private async invalidateIncident(
    state: RelationalStorageRecord<T>,
    entity: string,
    origin: boolean,
  ): Promise<boolean> {
    if (origin || (state.active && state.to === entity))
      return this.invalidateRecord(state);
    if (state.pending?.to === entity) return this.cancelPending(state);
    return true;
  }

  /** Native endpoint-wide authority/locator seek. No TypeInfo registry or query mirrors are consulted. */
  async cleanupEndpointPage(
    entityId: string,
    options: { limit: number; cursor?: string },
  ): Promise<{
    cursor?: string;
    evaluatedCount: number;
    invalidatedCount: number;
  }> {
    if (!Number.isSafeInteger(options.limit) || options.limit < 1)
      throw new Error("INVALID_RELATIONSHIP_LIMIT");
    const position = options.cursor
      ? (JSON.parse(options.cursor) as {
          phase: "state" | "locator";
          after?: string;
        })
      : { phase: "state" as const };
    if (!["state", "locator"].includes(position.phase))
      throw new Error("INVALID_ENDPOINT_CURSOR");
    const limit = Math.min(options.limit, RELATIONSHIP_STORAGE_BATCH_SIZE);
    const page = await this.storage.query({
      entityId,
      relation: "",
      direction: position.phase,
      limit,
      after: position.after,
    });
    if (page.records.length > limit)
      throw new Error("RELATIONSHIP_INVALID_SOURCE_PAGE");
    let invalidatedCount = 0;
    const slots = new Map<string, RelationalStorageRecord<T>>();
    for (const row of page.records) {
      if (!coherentRecord(row))
        throw new Error("RELATIONSHIP_DISCOVERY_INVALID");
      if (row.entityId !== entityId || row.direction !== position.phase)
        throw new Error("RELATIONSHIP_DISCOVERY_INVALID");
      if (position.phase === "state")
        slots.set(JSON.stringify([row.entityId, row.otherId]), row);
      else if (row.active) {
        const key = relationAuthorityKey(
          relationalRecordEdge(row).key,
          row.single,
        );
        const state = await this.storage.get(key);
        if (state) {
          if (!coherentRecord(state))
            throw new Error("RELATIONSHIP_AUTHORITY_INVALID");
          slots.set(JSON.stringify([state.entityId, state.otherId]), state);
        }
      }
    }
    for (const state of slots.values()) {
      const origin = state.from === entityId;
      const incident = origin
        ? state.active || !!state.pending
        : (state.active && state.to === entityId) ||
          state.pending?.to === entityId;
      if (incident) {
        if (!(await this.invalidateIncident(state, entityId, origin)))
          throw new Error("RELATIONSHIP_CONCURRENT_MUTATION");
        invalidatedCount++;
      } else if (!state.active && !state.pending && origin)
        await this.repairRecord(state);
    }
    if (position.phase === "locator")
      for (const locator of page.records) {
        if (locator.active) {
          await this.repairRecord(locator);
        }
      }
    const last = page.lastId ?? page.records.at(-1)?.otherId;
    if (page.cursor && (last === undefined || last === position.after))
      throw new Error("RELATIONSHIP_NON_ADVANCING_SOURCE");
    const cursor = page.cursor
      ? JSON.stringify({ phase: position.phase, after: last })
      : position.phase === "state"
        ? JSON.stringify({ phase: "locator" })
        : undefined;
    return {
      cursor,
      evaluatedCount: page.evaluatedCount ?? page.records.length,
      invalidatedCount,
    };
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
    const limit =
      options.limit === undefined
        ? RELATIONSHIP_STORAGE_BATCH_SIZE
        : options.limit;
    if (!Number.isSafeInteger(limit) || limit < 1)
      throw new Error("INVALID_RELATIONSHIP_LIMIT");
    const scope = JSON.stringify([entityId, relation, direction]);
    let after =
      decodeRelationalCursor(options.cursor, scope)?.lastId ?? options.after;
    const edges: Edge<T>[] = [];
    let readCount = 0;
    let evaluatedCount = 0;
    let nextCursor: string | undefined;
    do {
      const size = Math.min(
        RELATIONSHIP_STORAGE_BATCH_SIZE,
        limit - evaluatedCount,
      );
      const page = await this.storage.query({
        entityId,
        relation,
        direction,
        limit: size,
        after,
      });
      const examined = page.evaluatedCount ?? page.records.length;
      if (
        page.records.length > size ||
        !Number.isSafeInteger(examined) ||
        examined < page.records.length ||
        examined > size
      )
        throw new Error("RELATIONSHIP_INVALID_SOURCE_PAGE");
      const last = page.lastId ?? page.records.at(-1)?.otherId;
      if (
        page.cursor &&
        (last === undefined ||
          (after !== undefined && compareDocId(last, after) <= 0))
      )
        throw new Error("RELATIONSHIP_NON_ADVANCING_SOURCE");

      const rows = page.records.filter(
        (record) =>
          coherentRecord(record) &&
          record.entityId === entityId &&
          record.relation === relation &&
          record.direction === direction &&
          record.active &&
          (options.single === undefined || record.single === options.single),
      );
      const states = await this.readMany(
        rows.map((record) =>
          relationAuthorityKey(relationalRecordEdge(record).key, record.single),
        ),
      );
      for (const [index, record] of rows.entries())
        if (sameAuthority(states.records[index], record))
          edges.push(relationalRecordEdge(states.records[index]!));
      readCount += (page.readCount ?? 1) + states.readCount;
      evaluatedCount += examined;
      after = last;
      nextCursor = page.cursor;
    } while (nextCursor && evaluatedCount < limit);
    return {
      edges,
      readCount,
      evaluatedCount,
      nextCursor:
        nextCursor && after !== undefined
          ? encodeRelationalCursor({ lastId: after, scope })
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
