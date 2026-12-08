import {
  searchIndex,
  type IndexBackend,
  type IndexSearchOptions,
} from "../../../Indexing/query";
import { StructuredInMemoryBackend } from "../InMemoryDataItemDBDriver/Indexing/StructuredInMemoryBackend";
import { StructuredDdbBackend } from "../DynamoDBDataItemDBDriver/Indexing/StructuredDdbBackend";
import { InMemoryDynamoQueryClient } from "../DynamoDBDataItemDBDriver/Indexing/InMemoryDynamoQueryClient.test-utils";
import { StructuredS3Backend } from "../S3FileItemDBDriver/Indexing/StructuredS3Backend";
import { InMemoryS3IndexObjectStore } from "../S3FileItemDBDriver/Indexing/S3IndexObjectStore.test-utils";

/** Physical string-prefix cells: exact inclusion cannot be approximated by high sentinels. */
export const runPrefixCellSeeks = async () => {
  const memory = new StructuredInMemoryBackend(),
    client = new InMemoryDynamoQueryClient(),
    store = new InMemoryS3IndexObjectStore();
  const ddb = () =>
      new StructuredDdbBackend({ client, table: { tableName: "PrefixCells" } }),
    s3 = () => new StructuredS3Backend({ store });
  const variants = [
    { reader: memory, writer: memory, fresh: () => memory },
    { reader: ddb().reader, writer: ddb().writer, fresh: () => ddb().reader },
    { reader: s3().reader, writer: s3().writer, fresh: () => s3().reader },
  ];
  const data = [
    { id: "empty", value: "" },
    { id: "zero", value: "0" },
    { id: "a1", value: "a" },
    { id: "a2", value: "a" },
    { id: "aa", value: "aa" },
    { id: "ab", value: "ab" },
    { id: "unicode", value: "é" },
    { id: "emoji", value: "😀" },
    { id: "missing" },
    { id: "null", value: null },
  ];
  const expected = data.map((row) => row.id);
  const reverse = [
    "emoji",
    "unicode",
    "ab",
    "aa",
    "a2",
    "a1",
    "zero",
    "empty",
    "null",
    "missing",
  ];
  const outputs = [];
  for (const variant of variants) {
    const fields = {
      bucket: { type: "number" as const },
      value: { type: "string" as const },
    };
    for (const row of [...data].reverse())
      await variant.writer.write(
        row.id,
        { bucket: 1, ...("value" in row ? { value: row.value } : {}) },
        { typeName: "Row", occupancyFields: fields },
      );
    // Adjacent later chunks must not be walked after the selected chunk ends.
    for (let i = 0; i < 100; i++)
      await variant.writer.write(
        `other${i}`,
        { bucket: 20, value: `later${i}` },
        { typeName: "Row", occupancyFields: fields },
      );
    const expression = {
      type: "term" as const,
      field: "bucket",
      mode: "eq" as const,
      value: 1,
    };
    const base: IndexSearchOptions = {
      typeName: "Row",
      identityIndex: true,
      occupancyFields: fields,
      limits: {
        maxSortCandidates: 1,
        sourcePageSize: 16,
        maxCandidates: 80,
        maxBackendPages: 40,
      },
    };
    let correct = true,
      positions = true,
      deepBounded = true;
    for (const descending of [false, true])
      for (const pageSize of [1, 2])
        for (const batch of [1, 16]) {
          const ids: unknown[] = [];
          let cursor: string | undefined;
          let pages = 0;
          do {
            const page = await searchIndex(
              { values: variant.fresh() },
              expression,
              {
                ...base,
                limit: pageSize,
                cursor,
                orderBy: [
                  {
                    field: "value",
                    valueType: "string",
                    optional: true,
                    reverse: descending,
                  },
                ],
                limits: { ...base.limits, sourcePageSize: batch },
              },
            );
            ids.push(...page.candidateIds);
            cursor = page.cursor;
            if (cursor) {
              const token = JSON.parse(cursor);
              positions &&=
                Object.keys(token).sort().join() === "after,query,version" &&
                token.after.id === page.candidateIds.at(-1);
            }
            deepBounded &&=
              page.diagnostics.candidatesExamined <= 80 &&
              page.diagnostics.backendPagesRead <= 40;
            if (++pages > 20)
              throw new Error("Prefix traversal failed termination");
          } while (cursor);
          correct &&=
            JSON.stringify(ids) ===
            JSON.stringify(descending ? reverse : expected);
        }
    const first = await searchIndex({ values: variant.reader }, expression, {
      ...base,
      limit: 1,
      orderBy: [
        { field: "value", valueType: "string", optional: true, reverse: true },
      ],
    });
    const token = JSON.parse(first.cursor!);
    // An absent boundary cell is still a position, not an existing record requirement.
    const absent = await searchIndex({ values: variant.fresh() }, expression, {
      ...base,
      limit: 2,
      orderBy: [
        { field: "value", valueType: "string", optional: true, reverse: true },
      ],
      cursor: JSON.stringify({
        ...token,
        after: { id: "arbitrary", order: ["az"] },
      }),
    });
    outputs.push({
      correct,
      positions,
      deepBounded,
      absent: absent.candidateIds,
    });
  }
  return {
    memory: outputs[0],
    dynamoEqual: JSON.stringify(outputs[0]) === JSON.stringify(outputs[1]),
    s3Equal: JSON.stringify(outputs[0]) === JSON.stringify(outputs[2]),
  };
};
