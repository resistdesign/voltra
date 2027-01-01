import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import YAML from "yaml";
import { DEMO_HEALTH_EVENT } from "../../site/common/Constants";
import { DEMO_COLLECTION_TYPE_NAMES } from "../../site/common/DemoCollections";

type Resource = { Type: string; Properties: Record<string, unknown> };
type Template = {
  Resources: Record<string, Resource>;
  Outputs: Record<string, unknown>;
};

const readTemplate = (path: string): Template =>
  YAML.parse(readFileSync(path, "utf8")) as Template;

const verifyWorker = ({ Resources, Outputs }: Template): void => {
  const {
    DemoHealthFunction,
    DemoHealthFunctionRole,
    DemoHealthSchedule,
    DemoHealthInvocation,
    DemoHealthAsync,
  } = Resources;
  const ref = (name: string) => ({ Ref: name });
  const arn = (name: string) => ({ "Fn::GetAtt": [name, "Arn"] });
  const worker = DemoHealthFunction.Properties;
  assert.equal(DemoHealthFunction.Type, "AWS::Lambda::Function");
  assert.deepEqual(worker.Role, arn("DemoHealthFunctionRole"));
  assert.equal(worker.Handler, "index.healthHandler");
  assert.equal(worker.Runtime, "nodejs24.x");
  assert.equal(Resources.APIFunction.Properties.Runtime, "nodejs24.x");
  assert.equal(worker.Timeout, 120);
  assert.equal(worker.ReservedConcurrentExecutions, 1);
  assert.deepEqual(worker.Code, {
    ZipFile:
      'exports.healthHandler = async () => { throw new Error("Demo Health worker code is not activated"); };',
  });

  const variables = {
    NODE_OPTIONS: "--enable-source-maps",
    ...Object.fromEntries(
      DEMO_COLLECTION_TYPE_NAMES.map((type) => [
        `TABLE_${type.toUpperCase()}`,
        ref(`${type}Table`),
      ]),
    ),
    INDEXING_TABLE: ref("IndexingTable"),
    HEALTH_TABLE: ref("HealthTable"),
  };
  assert.deepEqual(worker.Environment, { Variables: variables });
  const api = Resources.APIFunction.Properties.Environment as {
    Variables: Record<string, unknown>;
  };
  for (const [key, value] of Object.entries(variables))
    assert.deepEqual(api.Variables[key], value, key);

  assert.deepEqual(DemoHealthFunctionRole, {
    Type: "AWS::IAM::Role",
    Properties: {
      ManagedPolicyArns: [
        "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole",
      ],
      AssumeRolePolicyDocument: {
        Version: "2012-10-17",
        Statement: [
          {
            Effect: "Allow",
            Action: ["sts:AssumeRole"],
            Principal: { Service: ["lambda.amazonaws.com"] },
          },
        ],
      },
      Policies: [
        {
          PolicyName: "demo-index-health",
          PolicyDocument: {
            Version: "2012-10-17",
            Statement: [
              {
                Effect: "Allow",
                Action: [
                  "dynamodb:GetItem",
                  "dynamodb:BatchGetItem",
                  "dynamodb:Scan",
                ],
                Resource: DEMO_COLLECTION_TYPE_NAMES.map((type) =>
                  arn(`${type}Table`),
                ),
              },
              {
                Effect: "Allow",
                Action: [
                  "dynamodb:GetItem",
                  "dynamodb:BatchGetItem",
                  "dynamodb:Query",
                  "dynamodb:Scan",
                  "dynamodb:PutItem",
                  "dynamodb:UpdateItem",
                  "dynamodb:DeleteItem",
                  "dynamodb:BatchWriteItem",
                ],
                Resource: [
                  arn("IndexingTable"),
                  { "Fn::Sub": "${IndexingTable.Arn}/index/*" },
                  arn("HealthTable"),
                ],
              },
            ],
          },
        },
      ],
    },
  });

  const retry = {
    MaximumEventAgeInSeconds: 300,
    MaximumRetryAttempts: 0,
  };
  assert.deepEqual(DemoHealthSchedule, {
    Type: "AWS::Events::Rule",
    Properties: {
      ScheduleExpression: "rate(15 minutes)",
      State: "ENABLED",
      Targets: [
        {
          Arn: arn("DemoHealthFunction"),
          Id: "Health",
          Input: JSON.stringify(DEMO_HEALTH_EVENT),
          RetryPolicy: retry,
        },
      ],
    },
  });
  assert.deepEqual(DemoHealthInvocation, {
    Type: "AWS::Lambda::Permission",
    Properties: {
      Action: "lambda:InvokeFunction",
      FunctionName: ref("DemoHealthFunction"),
      Principal: "events.amazonaws.com",
      SourceArn: arn("DemoHealthSchedule"),
    },
  });
  assert.deepEqual(DemoHealthAsync, {
    Type: "AWS::Lambda::EventInvokeConfig",
    Properties: {
      FunctionName: ref("DemoHealthFunction"),
      Qualifier: "$LATEST",
      ...retry,
    },
  });
  assert.deepEqual(Outputs.DemoHealthFunctionName, {
    Description:
      "AWS Lambda function for the trusted scheduled demo Health pass.",
    Value: ref("DemoHealthFunction"),
  });
  assert.deepEqual(
    Object.entries(Resources)
      .filter(([, resource]) =>
        JSON.stringify(resource).includes('"DemoHealthFunction"'),
      )
      .map(([id]) => id)
      .sort(),
    ["DemoHealthAsync", "DemoHealthInvocation", "DemoHealthSchedule"],
  );
};

const verifyBaseline = (before: Template, after: Template): void => {
  const addedResources = [
    "DemoHealthAsync",
    "DemoHealthFunction",
    "DemoHealthFunctionRole",
    "DemoHealthInvocation",
    "DemoHealthSchedule",
  ];
  const addedOutputs = ["DemoHealthFunctionName"];
  const additions = (
    original: Record<string, unknown>,
    revised: Record<string, unknown>,
  ) =>
    Object.keys(revised)
      .filter((name) => !Object.hasOwn(original, name))
      .sort();
  assert.deepEqual(
    additions(before.Resources, after.Resources),
    addedResources,
  );
  assert.deepEqual(additions(before.Outputs, after.Outputs), addedOutputs);
  const existing = structuredClone(after);
  for (const id of addedResources) delete existing.Resources[id];
  for (const id of addedOutputs) delete existing.Outputs[id];
  assert.equal(before.Resources.APIFunction.Properties.Runtime, "nodejs20.x");
  existing.Resources.APIFunction.Properties.Runtime = "nodejs20.x";
  assert.deepEqual(existing, before, "Existing template definitions");
  console.log(
    `PASS: compared ${Object.keys(before.Resources).length} existing resources and ${Object.keys(before.Outputs).length} outputs; only APIFunction.Properties.Runtime changed (nodejs20.x to nodejs24.x); added exactly five worker resources and one output`,
  );
};

const after = readTemplate("site-dist/iac/index.yml");
verifyWorker(after);
console.log(
  "PASS: both Lambda runtimes, worker timeout, concurrency, retry limits, scoped invocation and exact storage IAM",
);
if (process.env.VOLTRA_BASELINE_IAC) {
  verifyBaseline(readTemplate(process.env.VOLTRA_BASELINE_IAC), after);
}
