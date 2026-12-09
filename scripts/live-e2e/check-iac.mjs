import fs from "node:fs";
import assert from "node:assert/strict";
import YAML from "yaml";
// Resource preservation is compared using the generated pre-change artifact when supplied.
const baseline = process.env.VOLTRA_BASELINE_IAC;
if (!baseline)
  throw new Error("VOLTRA_BASELINE_IAC must name the generated main template");
const before = YAML.parse(fs.readFileSync(baseline, "utf8"));
const after = YAML.parse(fs.readFileSync("site-dist/iac/index.yml", "utf8"));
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
assert.deepEqual(added.sort(), expected);
for (const name of added) {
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
  `PASS: preserved ${Object.keys(before.Resources).length} existing resources; added exactly ${added.length} on-demand canonical tables, one numeric primary; no new indexes/infrastructure.`,
);
