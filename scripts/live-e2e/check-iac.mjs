import fs from "node:fs";
import assert from "node:assert/strict";
import YAML from "yaml";
const after = YAML.parse(fs.readFileSync("site-dist/iac/index.yml", "utf8"));
const healthResources = [
  "DemoHealthFunction",
  "DemoHealthFunctionRole",
  "DemoHealthSchedule",
  "DemoHealthInvocation",
  "DemoHealthAsync",
];
const {
  DemoHealthFunction,
  DemoHealthFunctionRole,
  DemoHealthSchedule,
  DemoHealthInvocation,
  DemoHealthAsync,
} = after.Resources;
const worker = DemoHealthFunction.Properties;
assert.equal(DemoHealthFunction.Type, "AWS::Lambda::Function");
assert.equal(worker.Handler, "index.healthHandler");
assert.equal(worker.Timeout, 120);
assert.equal(worker.ReservedConcurrentExecutions, 1);
assert.deepEqual(worker.Environment.Variables.HEALTH_TABLE, {
  Ref: "HealthTable",
});
assert.deepEqual(worker.Environment.Variables.INDEXING_TABLE, {
  Ref: "IndexingTable",
});
assert.equal(
  DemoHealthSchedule.Properties.ScheduleExpression,
  "rate(15 minutes)",
);
assert.equal(DemoHealthSchedule.Properties.State, "ENABLED");
assert.deepEqual(
  DemoHealthSchedule.Properties.Targets.map(({ Arn, Input }) => [
    Arn,
    JSON.parse(Input),
  ]),
  [
    [
      { "Fn::GetAtt": ["DemoHealthFunction", "Arn"] },
      { voltraScheduledHealth: true },
    ],
  ],
);
assert.deepEqual(DemoHealthInvocation.Properties, {
  Action: "lambda:InvokeFunction",
  FunctionName: { Ref: "DemoHealthFunction" },
  Principal: "events.amazonaws.com",
  SourceArn: { "Fn::GetAtt": ["DemoHealthSchedule", "Arn"] },
});
assert.equal(DemoHealthAsync.Properties.MaximumRetryAttempts, 0);
const statements =
  DemoHealthFunctionRole.Properties.Policies[0].PolicyDocument.Statement;
assert.deepEqual(statements[0].Action, [
  "dynamodb:GetItem",
  "dynamodb:BatchGetItem",
  "dynamodb:Scan",
]);
assert.ok(
  statements[0].Resource.some(
    (resource) => resource["Fn::GetAtt"][0] === "PersonTable",
  ),
);
assert.deepEqual(statements[1].Resource, [
  { "Fn::GetAtt": ["IndexingTable", "Arn"] },
  { "Fn::Sub": "${IndexingTable.Arn}/index/*" },
  { "Fn::GetAtt": ["HealthTable", "Arn"] },
]);
assert.deepEqual(after.Outputs.DemoHealthFunctionName.Value, {
  Ref: "DemoHealthFunction",
});
console.log(
  "PASS: trusted serialized 15-minute Health worker, scoped invoke permission and storage IAM",
);

const baseline = process.env.VOLTRA_BASELINE_IAC;
if (baseline) {
  const before = YAML.parse(fs.readFileSync(baseline, "utf8"));
  for (const [name, resource] of Object.entries(before.Resources)) {
    if (name === "APIFunction") {
      const oldProperties = structuredClone(resource.Properties),
        newProperties = structuredClone(after.Resources[name].Properties);
      const variables = newProperties.Environment.Variables;
      for (const key of Object.keys(variables))
        if (key.startsWith("TABLE_COMMUNITY")) delete variables[key];
      assert.deepEqual(
        newProperties,
        oldProperties,
        `Unexpected API function change ${name}`,
      );
    } else
      assert.deepEqual(
        after.Resources[name],
        resource,
        `Existing resource changed ${name}`,
      );
  }
  const added = Object.keys(after.Resources).filter(
    (name) => !before.Resources[name],
  );
  const expected = [
    "Community",
    "CommunityMember",
    "CommunityPost",
    "CommunityComment",
    "CommunityCatalog",
    "CommunityReceipt",
    "CommunityRestricted",
  ]
    .map((n) => `${n}Table`)
    .sort();
  assert.deepEqual(
    added.filter((name) => !healthResources.includes(name)).sort(),
    expected,
  );
  for (const name of expected) {
    const resource = after.Resources[name];
    assert.equal(resource.Type, "AWS::DynamoDB::Table");
    assert.equal(resource.Properties.BillingMode, "PAY_PER_REQUEST");
    assert.equal(
      resource.Properties.AttributeDefinitions[0].AttributeType,
      name === "CommunityReceiptTable" ? "N" : "S",
    );
    assert.equal(resource.Properties.GlobalSecondaryIndexes, undefined);
  }
  console.log(
    `PASS: preserved ${Object.keys(before.Resources).length} existing resources; added exactly ${expected.length} on-demand canonical tables, one numeric primary.`,
  );
}
