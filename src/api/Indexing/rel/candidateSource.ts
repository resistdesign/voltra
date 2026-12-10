import type { CandidateSource } from "../query/Types";
import type { DocId } from "../Types";
import {
  encodeRelationEntityId,
  decodeRelationEntityId,
} from "./entityIdentity";
import type { Direction, EdgeKey, RelationalBackend } from "./Types";

/** Native directional membership adapter for the existing set planner. No public cross-type criteria API. */
export const relationalCandidateSource = (config: {
  backend: RelationalBackend;
  entityId: string;
  relation: string;
  direction: Direction;
  memberType: string;
  single?: boolean;
  /** ORM supplies current TypeInfo/typed canonical endpoint verification. */
  verify: (key: EdgeKey) => Promise<boolean>;
}): CandidateSource => {
  const key = JSON.stringify([
    "relationship",
    config.entityId,
    config.relation,
    config.direction,
    config.memberType,
  ]);
  const edgeFor = (id: DocId): EdgeKey =>
    config.direction === "out"
      ? {
          from: config.entityId,
          to: encodeRelationEntityId(config.memberType, id),
          relation: config.relation,
        }
      : {
          from: encodeRelationEntityId(config.memberType, id),
          to: config.entityId,
          relation: config.relation,
        };
  return {
    key,
    logicalIdentity: {
      relation: config.relation,
      entity: config.entityId,
      direction: config.direction,
      memberType: config.memberType,
    },
    kind: "term",
    ordering: [],
    read: async (options, execution) => {
      const page = await (config.direction === "out"
        ? config.backend.getOutgoing(config.entityId, config.relation, {
            limit: options.limit,
            single: config.single,
            cursor: options.cursor,
            after: options.after
              ? encodeRelationEntityId(config.memberType, options.after.id)
              : undefined,
          })
        : config.backend.getIncoming(config.entityId, config.relation, {
            limit: options.limit,
            single: config.single,
            cursor: options.cursor,
            after: options.after
              ? encodeRelationEntityId(config.memberType, options.after.id)
              : undefined,
          }));
      // Each physical row may require one authority read. Endpoint verification uses two canonical reads.
      const examined = page.evaluatedCount ?? page.edges.length;
      execution.read(page.readCount ?? 1 + examined);
      execution.examine(examined);
      const candidates = [];
      for (const edge of page.edges) {
        if (
          edge.key.relation !== config.relation ||
          (config.direction === "out" ? edge.key.from : edge.key.to) !==
            config.entityId
        )
          continue;
        execution.read(2);
        if (await config.verify(edge.key))
          candidates.push({
            id: decodeRelationEntityId(
              config.memberType,
              config.direction === "out" ? edge.key.to : edge.key.from,
            ),
          });
      }
      return { candidates, cursor: page.nextCursor };
    },
    contains: async (ids, execution) => {
      const unique = [...new Set(ids)],
        edges = unique.map(edgeFor);
      execution.examine(unique.length);
      const members = config.backend.hasEdges
        ? await config.backend.hasEdges(edges, {
            single: config.single,
            onRead: (count) => execution.read(count),
          })
        : await Promise.all(
            edges.map(async (edge) => {
              execution.read(2);
              return config.backend.hasEdge(edge, { single: config.single });
            }),
          );
      const matches = [];
      for (let i = 0; i < unique.length; i++) {
        if (!members[i]) continue;
        execution.read(2);
        if (await config.verify(edges[i]))
          matches.push({ id: unique[i], order: [] });
      }
      return matches;
    },
  };
};
