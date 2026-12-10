import { ItemRelationshipInfoIdentifyingKeys } from "../../common/ItemRelationshipInfoTypes";
import {
  ComparisonOperators as Op,
  type SearchCriteria,
} from "../../common/SearchTypes";
import type {
  TypeInfoDataItem,
  TypeInfoMap,
} from "../../common/TypeParsing/TypeInfo";
import { TypeInfoORMService } from "./TypeInfoORMService";
import { InMemoryDataItemDBDriver } from "./drivers/InMemoryDataItemDBDriver";
import { FullTextMemoryBackend } from "./drivers/InMemoryDataItemDBDriver/Indexing/FullTextMemoryBackend";
import { StructuredInMemoryBackend } from "./drivers/InMemoryDataItemDBDriver/Indexing/StructuredInMemoryBackend";
import { InMemoryItemRelationshipDBDriver } from "./drivers/InMemoryItemRelationshipDBDriver";
import { getTypeInfoORMIndexingConfigFromTypeInfoMap } from "./getTypeInfoORMIndexingConfigFromTypeInfoMap";

const field = (type: "string" | "number", optional = false) => ({
  type,
  array: false,
  readonly: false,
  optional,
});
const map = (): TypeInfoMap => ({
  Record: {
    primaryField: "id",
    tags: { fullPaging: true },
    fields: {
      id: field("string"),
      score: {
        ...field("number"),
        tags: { indexed: { exact: true, range: true } },
      },
      title: { ...field("string"), tags: { indexed: { text: true } } },
      group: { ...field("string"), tags: { indexed: { exact: true } } },
      rank: field("number", true),
    },
  },
});
const build = async (indexed = true, count = 24) => {
  const typeInfoMap = map();
  let next = 0;
  const driver = new InMemoryDataItemDBDriver<TypeInfoDataItem, "id">({
    tableName: "records",
    uniquelyIdentifyingFieldName: "id",
    generateUniqueIdentifier: () => String(++next).padStart(3, "0"),
  });
  const relations = new InMemoryItemRelationshipDBDriver({
    tableName: "relations",
    uniquelyIdentifyingFieldName: ItemRelationshipInfoIdentifyingKeys.id,
  });
  const values = new StructuredInMemoryBackend();
  const config = {
    typeInfoMap,
    getDriver: () => driver,
    getRelationshipDriver: () => relations,
    indexing: indexed
      ? getTypeInfoORMIndexingConfigFromTypeInfoMap(typeInfoMap, {
          backend: {
            values,
            valueWriter: values,
            text: new FullTextMemoryBackend(),
          },
        })
      : undefined,
  };
  const writer = new TypeInfoORMService({ ...config });
  for (let index = 0; index < count; index++)
    await writer.create("Record", {
      score: Math.floor(index / 2),
      title: index % 2 ? "distributed runtime" : "distributed x runtime",
      group: index % 3 ? "a" : "b",
      rank: 24 - index,
    });
  return { config, writer, driver };
};
export const runOrderedORMBooleanAndText = async () => {
  const { writer } = await build();
  const criteria: SearchCriteria = {
    and: [
      {
        or: [
          { fieldName: "group", operator: Op.EQUALS, value: "a" },
          { fieldName: "group", operator: Op.EQUALS, value: "b" },
        ],
      },
      {
        not: {
          fieldName: "title",
          operator: Op.TEXT_PHRASE,
          value: "distributed runtime",
        },
      },
    ],
  };
  const ids: unknown[] = [];
  let cursor: string | undefined;
  let pages = 0;
  do {
    const page = await writer.list(
      "Record",
      {
        criteria,
        sortFields: [{ field: "score", reverse: true }],
        itemsPerPage: 3,
        cursor,
      },
      ["id"],
    );
    ids.push(...page.items.map((item) => item.id));
    cursor = page.cursor;
    pages++;
  } while (cursor && pages < 20);
  const phrase = await writer.list(
    "Record",
    {
      criteria: {
        fieldName: "title",
        operator: Op.TEXT_PHRASE,
        value: "distributed runtime",
      },
      itemsPerPage: 3,
      sortFields: [{ field: "score" }],
    },
    ["id"],
  );
  const punctuation = await writer.list(
    "Record",
    {
      itemsPerPage: 3,
      sortFields: [{ field: "score" }],
      criteria: { fieldName: "title", operator: Op.LIKE, value: "---" },
    },
    ["id"],
  );
  return {
    ids,
    pages,
    terminal: !cursor,
    phrase: phrase.items.map((item) => item.id),
    punctuation: punctuation.items.map((item) => item.id),
  };
};

export const runCanonicalCompoundAndAllItems = async () => {
  const { writer } = await build(false);
  const ids: unknown[] = [];
  let cursor: string | undefined;
  let pages = 0;
  do {
    const page = await writer.list("Record", { itemsPerPage: 5, cursor }, [
      "id",
    ]);
    ids.push(...page.items.map((item) => item.id));
    cursor = page.cursor;
    pages++;
  } while (cursor && pages < 20);
  const tuple = await writer.list(
    "Record",
    {
      itemsPerPage: 3,
      sortFields: [{ field: "score", reverse: true }, { field: "rank" }],
      criteria: {
        fieldName: "score",
        operator: Op.GREATER_THAN_OR_EQUAL,
        value: 10,
      },
    },
    ["id"],
  );
  return {
    total: ids.length,
    unique: new Set(ids).size,
    first: ids[0],
    last: ids.at(-1),
    terminal: !cursor,
    tuple: tuple.items.map((item) => item.id),
  };
};
const caught = async (action: () => Promise<unknown>) => {
  try {
    await action();
    return "none";
  } catch (error: any) {
    return error.code ?? error.message;
  }
};
/** A bounded exact canonical domain can be sparse within a larger bounded scan. */
export const runSparseCanonicalCompound = async () => {
  const { writer } = await build(false, 640);
  const page = await writer.list(
    "Record",
    {
      itemsPerPage: 2,
      sortFields: [{ field: "score", reverse: true }, { field: "rank" }],
      criteria: {
        fieldName: "score",
        operator: Op.GREATER_THAN_OR_EQUAL,
        value: 318,
      },
    },
    ["id"],
  );
  const next = await writer.list(
    "Record",
    {
      itemsPerPage: 2,
      sortFields: [{ field: "score", reverse: true }, { field: "rank" }],
      criteria: {
        fieldName: "score",
        operator: Op.GREATER_THAN_OR_EQUAL,
        value: 318,
      },
      cursor: page.cursor,
    },
    ["id"],
  );
  return {
    ids: [...page.items, ...next.items].map((item) => item.id),
    terminal: !next.cursor,
  };
};

/** Static constraints remain independent of application policy; logical positions survive live changes. */
export const runStaticConstraintsAndPositions = async () => {
  const { writer, config } = await build();
  const request = { itemsPerPage: 1, sortFields: [{ field: "score" }] };
  const first = await writer.list("Record", request, ["id"]);
  await writer.delete("Record", "001");
  const next = await writer.list(
    "Record",
    { ...request, cursor: first.cursor },
    ["id"],
  );
  await writer.update("Record", { id: "002", score: 99 });
  const moved = await writer.list(
    "Record",
    { ...request, cursor: next.cursor },
    ["id"],
  );
  const position = JSON.parse(first.cursor!);
  const fabricated = await writer.list(
    "Record",
    {
      ...request,
      cursor: JSON.stringify({
        ...position,
        after: { id: "nonexistent", order: [5.5] },
      }),
    },
    ["id"],
  );
  const wrongId = await caught(() =>
    writer.list(
      "Record",
      {
        ...request,
        cursor: JSON.stringify({ ...position, after: { id: 1, order: [0] } }),
      },
      ["id"],
    ),
  );
  const rejected = async (action: () => Promise<unknown>) => {
    try {
      await action();
      return false;
    } catch {
      return true;
    }
  };
  config.typeInfoMap.Record.fields!.score.tags = {
    ...config.typeInfoMap.Record.fields!.score.tags,
    deniedOperations: { READ: true },
  };
  const hiddenTree = await rejected(() =>
    writer.list(
      "Record",
      {
        criteria: {
          or: [
            { fieldName: "group", operator: Op.EQUALS, value: "a" },
            { not: { fieldName: "score", operator: Op.EQUALS, value: 2 } },
          ],
        },
      },
      ["id"],
    ),
  );
  const hiddenOrder = await rejected(() =>
    writer.list("Record", request, ["id"]),
  );
  const hiddenProjection = await rejected(() =>
    writer.list("Record", {}, ["score"]),
  );
  config.typeInfoMap.Record.fields!.id.tags = {
    deniedOperations: { READ: true },
  };
  const hiddenPrimary = await rejected(() =>
    writer.list("Record", {}, ["group"]),
  );
  const unknownType = await rejected(() => writer.list("Unknown", {}));
  return {
    next: next.items[0].id,
    moved: moved.items[0].id,
    fabricated: fabricated.items[0].id,
    wrongId,
    hiddenTree,
    hiddenOrder,
    hiddenProjection,
    hiddenPrimary,
    unknownType,
  };
};

/** Type/field relationship restrictions cannot be bypassed through traversal methods. */
export const runStaticRelationshipRestrictions = async () => {
  const { writer, config } = await build(false);
  config.typeInfoMap.Record.fields!.friend = {
    type: "string",
    array: true,
    optional: true,
    readonly: false,
    typeReference: "Record",
  };
  const relationship = {
    fromTypeName: "Record",
    fromTypeFieldName: "friend",
    fromTypePrimaryFieldValue: "001",
    toTypePrimaryFieldValue: "002",
  };
  const { toTypePrimaryFieldValue: _target, ...origin } = relationship;
  const rejected = async (action: () => Promise<unknown>) => {
    try {
      await action();
      return false;
    } catch {
      return true;
    }
  };
  await writer.createRelationship(relationship);
  const initial = await writer.listRelatedItems(
    { relationshipItemOrigin: origin },
    ["id"],
  );
  config.typeInfoMap.Record.fields!.friend.tags = {
    deniedOperations: { READ: true },
  };
  const readDenied = await rejected(() =>
    writer.listRelatedItems({ relationshipItemOrigin: origin }, ["id"]),
  );
  config.typeInfoMap.Record.fields!.friend.tags = {
    deniedOperations: { UPDATE: true },
  };
  const setDenied = await rejected(() =>
    writer.createRelationship(relationship),
  );
  const unsetDenied = await rejected(() =>
    writer.deleteRelationship(relationship),
  );
  config.typeInfoMap.Record.fields!.friend.tags = undefined;
  config.typeInfoMap.Record.tags = { deniedOperations: { READ: true } };
  const typeDenied = await rejected(() =>
    writer.listRelationships({ relationshipItemOrigin: origin }),
  );
  return {
    initial: initial.items.map((item) => item.id),
    readDenied,
    setDenied,
    unsetDenied,
    typeDenied,
  };
};

/** Index-free mutations perform no obsolete permission/snapshot reads; indexed updates retain real snapshots. */
export const runNecessaryCanonicalReads = async () => {
  const plain = await build(false);
  let reads = 0;
  const read = plain.driver.readItem;
  plain.driver.readItem = async (...args) => {
    reads++;
    return read(...args);
  };
  await plain.writer.update("Record", { id: "001", score: 42, rank: null });
  const updateReads = reads;
  await plain.writer.delete("Record", "002");
  const deleteReads = reads - updateReads;
  const projected = await plain.writer.read("Record", "001", ["score"]);
  const projectionReads = reads - updateReads - deleteReads;
  const current = await read("001");
  const indexed = await build(true);
  let snapshotReads = 0;
  const indexedRead = indexed.driver.readItem;
  indexed.driver.readItem = async (...args) => {
    snapshotReads++;
    return indexedRead(...args);
  };
  await indexed.writer.update("Record", { id: "001", score: 42 });
  return {
    updateReads,
    deleteReads,
    projectionReads,
    updated: projected.score,
    nullPreserved: current.rank === null,
    snapshotReads,
  };
};

/** Early winners survive later verification batches in both ORM source paths. */
export const runLargeORMCompoundWinners = async () => {
  const cases = [];
  for (const indexed of [false, true]) {
    const { writer } = await build(indexed, 640);
    const query = {
      sortFields: [{ field: "score" }, { field: "rank", reverse: true }],
      itemsPerPage: 3,
    };
    const first = await writer.list("Record", query, ["id", "rank"]);
    const next = await writer.list(
      "Record",
      { ...query, cursor: first.cursor },
      ["id", "rank"],
    );
    cases.push({ first: first.items, next: next.items });
  }
  return {
    parity: JSON.stringify(cases[0]) === JSON.stringify(cases[1]),
    ...cases[0],
  };
};
