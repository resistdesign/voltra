import {
  ComparisonOperators as Op,
  type SearchCriteria,
} from "../../common/SearchTypes";
import { TypeInfoORMService } from "./TypeInfoORMService";
import { InMemoryDataItemDBDriver } from "./drivers/InMemoryDataItemDBDriver";
import { InMemoryItemRelationshipDBDriver } from "./drivers/InMemoryItemRelationshipDBDriver";
import { ItemRelationshipInfoIdentifyingKeys } from "../../common/ItemRelationshipInfoTypes";
import { StructuredInMemoryBackend } from "./drivers/InMemoryDataItemDBDriver/Indexing/StructuredInMemoryBackend";
import { FullTextMemoryBackend } from "./drivers/InMemoryDataItemDBDriver/Indexing/FullTextMemoryBackend";
import { getTypeInfoORMIndexingConfigFromTypeInfoMap } from "./getTypeInfoORMIndexingConfigFromTypeInfoMap";
import { DACConstraintType as Rule, type DACRole } from "../DataAccessControl";
import type {
  TypeInfoMap,
  TypeInfoDataItem,
} from "../../common/TypeParsing/TypeInfo";

const secret = "voltra-orm-ordered-set-test-secret-0000000000000";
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
const build = async (indexed = true) => {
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
    cursorSecret: secret,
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
          limits: {
            sourcePageSize: 4,
            maxSortCandidates: 8,
            maxBackendPages: 100,
          },
        })
      : undefined,
  };
  const writer = new TypeInfoORMService({ ...config, useDAC: false });
  for (let index = 0; index < 24; index++)
    await writer.create("Record", {
      score: Math.floor(index / 2),
      title: index % 2 ? "distributed runtime" : "distributed x runtime",
      group: index % 3 ? "a" : "b",
      rank: 24 - index,
    });
  return { config, writer, driver };
};

export const runOrderedORMReauthorization = async () => {
  const { config } = await build();
  let denySecond = false;
  const root: DACRole = {
    id: "reader",
    constraints: [],
    childRoleIds: ["child"],
  };
  let roleLoads = 0;
  const getDACRoleById = async (roleId: string): Promise<DACRole> => {
    roleLoads++;
    return roleId === "reader"
      ? root
      : {
          id: "child",
          constraints: [
            {
              type: Rule.ALLOW,
              pathIsPrefix: true,
              resourcePath: ["orm", "READ", "Record"],
            },
            {
              type: Rule.DENY,
              pathIsPrefix: true,
              resourcePath: ["orm", "READ", "Record", "024"],
            },
            ...(denySecond
              ? [
                  {
                    type: Rule.DENY,
                    pathIsPrefix: true,
                    resourcePath: ["orm", "READ", "Record", "002"],
                  },
                ]
              : []),
          ],
        };
  };
  const orm = new TypeInfoORMService({
    ...config,
    indexing: {
      ...config.indexing!,
      limits: { ...config.indexing!.limits, maxSortCandidates: 32 },
    },
    useDAC: true,
    dacConfig: {
      itemResourcePathPrefix: ["orm"],
      relationshipResourcePathPrefix: ["rel"],
      getDACRoleById,
    },
  });
  const context = { accessingRoleId: "reader" };
  const query = { itemsPerPage: 1, sortFields: [{ field: "score" }] };
  const first = await orm.list("Record", query, ["id"], context);
  const firstLoads = roleLoads;
  denySecond = true;
  const second = await orm.list(
    "Record",
    { ...query, cursor: first.cursor },
    ["id"],
    context,
  );
  return {
    first: first.items.map((item) => item.id),
    second: second.items.map((item) => item.id),
    rolesRefreshed: roleLoads > firstLoads,
    loadsBounded: roleLoads === 4,
  };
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

/** Hidden predicate values cannot select index work or reveal themselves via plan limits. */
export const runProtectedPredicateWork = async () => {
  const { config, driver } = await build();
  const { WILDCARD_SIGNIFIER_PROTOTYPE } = await import("../DataAccessControl");
  const role: DACRole = {
    id: "reader",
    constraints: [
      {
        type: Rule.ALLOW,
        pathIsPrefix: true,
        resourcePath: ["orm", "READ", "Record"],
      },
      {
        type: Rule.DENY,
        resourcePath: [
          "orm",
          "READ",
          "Record",
          WILDCARD_SIGNIFIER_PROTOTYPE,
          "title",
          "distributed runtime",
        ],
      },
    ],
  };
  let scans = 0,
    indexReads = 0;
  const list = driver.listItems;
  driver.listItems = async (...args) => {
    scans++;
    return list(...args);
  };
  const text = config.indexing!.backend.text! as FullTextMemoryBackend;
  const query = text.queryLossyPostingsPage.bind(text);
  text.queryLossyPostingsPage = async (...args) => {
    indexReads++;
    return query(...args);
  };
  const orm = new TypeInfoORMService({
    ...config,
    indexing: {
      ...config.indexing!,
      limits: { ...config.indexing!.limits, maxSortCandidates: 4 },
    },
    useDAC: true,
    dacConfig: {
      itemResourcePathPrefix: ["orm"],
      relationshipResourcePathPrefix: ["rel"],
      getDACRoleById: async () => role,
    },
  });
  const run = (value: string) =>
    orm.list(
      "Record",
      {
        itemsPerPage: 1,
        sortFields: [{ field: "score" }],
        criteria: { fieldName: "title", operator: Op.TEXT_PHRASE, value },
      },
      ["id"],
      { accessingRoleId: "reader" },
    );
  const hidden = await run("distributed runtime");
  const firstReads = scans;
  const absent = await run("never present");
  return {
    hidden: hidden.items,
    absent: absent.items,
    terminal: !hidden.cursor && !absent.cursor,
    sameCanonicalWork: scans - firstReads === firstReads,
    indexReads,
  };
};
