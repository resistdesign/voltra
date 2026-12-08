import { InMemoryDynamoQueryClient } from "../DynamoDBDataItemDBDriver/Indexing/InMemoryDynamoQueryClient.test-utils";
import { createRelationEdgesDdbDependencies } from "../DynamoDBDataItemDBDriver/Indexing/RelationalDdb";
import { RelationalInMemoryBackend } from "../InMemoryDataItemDBDriver/Indexing/RelationalInMemoryBackend";
import {
  decodeRelationalCursor,
  encodeRelationalCursor,
} from "../../../Indexing/rel/Cursor";
import {
  RelationalDdbBackend,
  type RelationEdgesDdbItem,
  buildRelationEdgeDdbItem,
  buildRelationEdgeDdbKey,
  encodeRelationEdgePartitionKey,
  relationEdgesSchema,
} from "../DynamoDBDataItemDBDriver/Indexing/RelationalDdb";
import {
  handler as relationalHandler,
  setRelationalHandlerDependencies,
} from "../../../Indexing/rel/Handlers";

export const runRelationalIndexingScenario = async () => {
  const inMemoryBackend = new RelationalInMemoryBackend<{ weight: number }>();
  await inMemoryBackend.putEdge({
    key: { from: "a", to: "b", relation: "owns" },
    metadata: { weight: 1 },
  });
  await inMemoryBackend.putEdge({
    key: { from: "a", to: "c", relation: "owns" },
    metadata: { weight: 2 },
  });

  const outgoingPage1 = await inMemoryBackend.getOutgoing("a", "owns", {
    limit: 1,
  });
  const outgoingPage2 = await inMemoryBackend.getOutgoing("a", "owns", {
    limit: 1,
    cursor: outgoingPage1.nextCursor,
  });
  const incomingPage = await inMemoryBackend.getIncoming("b", "owns");

  const relationalCursor = encodeRelationalCursor({
    lastId: "b",
    scope: JSON.stringify(["a", "owns", "out"]),
  });
  const relationalCursorDecoded = decodeRelationalCursor(relationalCursor);

  const ddbBackend = new RelationalDdbBackend<{ weight: number }>(
    createRelationEdgesDdbDependencies({
      client: new InMemoryDynamoQueryClient(),
      table: { tableName: "Relations" },
    }),
  );

  await ddbBackend.putEdge({
    key: { from: "a", to: "b", relation: "owns" },
    metadata: { weight: 1 },
  });
  await ddbBackend.putEdge({
    key: { from: "a", to: "c", relation: "owns" },
    metadata: { weight: 2 },
  });
  const ddbPage1 = await ddbBackend.getOutgoing("a", "owns", { limit: 1 });
  const ddbPage2 = await ddbBackend.getOutgoing("a", "owns", {
    limit: 1,
    cursor: ddbPage1.nextCursor,
  });
  await ddbBackend.removeEdge({ from: "a", to: "b", relation: "owns" });
  const ddbAfterRemove = await ddbBackend.getOutgoing("a", "owns");

  setRelationalHandlerDependencies({ backend: inMemoryBackend });
  const handlerPut = await relationalHandler({
    action: "edge/put",
    edge: { key: { from: "x", to: "y", relation: "likes" } },
  });
  const handlerQuery = await relationalHandler({
    action: "edge/query",
    direction: "out",
    entityId: "x",
    relation: "likes",
    limit: 10,
  });

  return {
    outgoingPage1,
    outgoingPage2,
    incomingPage,
    relationalCursor,
    relationalCursorDecoded,
    ddbSchema: relationEdgesSchema,
    ddbKey: buildRelationEdgeDdbKey("a", "owns", "out", "b"),
    ddbItem: buildRelationEdgeDdbItem("a", "owns", "out", "b", {
      weight: 1,
    }),
    ddbPartitionKey: encodeRelationEdgePartitionKey("a", "owns", "out"),
    ddbPage1,
    ddbPage2,
    ddbAfterRemove,
    handlerPut,
    handlerQuery,
  };
};

export const runRelationalIndexingOutgoingPage1Scenario = async () =>
  (await runRelationalIndexingScenario()).outgoingPage1;

export const runRelationalIndexingOutgoingPage2Scenario = async () =>
  (await runRelationalIndexingScenario()).outgoingPage2;

export const runRelationalIndexingIncomingPageScenario = async () =>
  (await runRelationalIndexingScenario()).incomingPage;

export const runRelationalIndexingCursorScenario = async () =>
  (await runRelationalIndexingScenario()).relationalCursor;

export const runRelationalIndexingCursorDecodedScenario = async () =>
  (await runRelationalIndexingScenario()).relationalCursorDecoded;

export const runRelationalIndexingDdbSchemaScenario = async () =>
  (await runRelationalIndexingScenario()).ddbSchema;

export const runRelationalIndexingDdbKeyScenario = async () =>
  (await runRelationalIndexingScenario()).ddbKey;

export const runRelationalIndexingDdbItemScenario = async () =>
  (await runRelationalIndexingScenario()).ddbItem;

export const runRelationalIndexingDdbPartitionKeyScenario = async () =>
  (await runRelationalIndexingScenario()).ddbPartitionKey;

export const runRelationalIndexingDdbPage1Scenario = async () =>
  (await runRelationalIndexingScenario()).ddbPage1;

export const runRelationalIndexingDdbPage2Scenario = async () =>
  (await runRelationalIndexingScenario()).ddbPage2;

export const runRelationalIndexingDdbAfterRemoveScenario = async () =>
  (await runRelationalIndexingScenario()).ddbAfterRemove;

export const runRelationalIndexingHandlerPutScenario = async () =>
  (await runRelationalIndexingScenario()).handlerPut;

export const runRelationalIndexingHandlerQueryScenario = async () =>
  (await runRelationalIndexingScenario()).handlerQuery;
