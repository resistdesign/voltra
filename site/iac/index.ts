// This is the IaC for a Demo API used to test `api` package code.
import { SimpleCFT } from "../../src/iac";
import {
  addCloudFunction,
  addDatabase,
  addDNS,
  addIndexDatabase,
  addGateway,
  addSecureFileStorage,
  addSSLCertificate,
} from "../../src/iac/packs";
import Path from "path";
import FS from "fs";
import { fileURLToPath } from "url";
import {
  BASE_DOMAIN,
  DEMO_HEALTH_MCP_ROUTE_PATH,
  DEMO_HEALTH_EVENT,
  DEMO_LAMBDA_RUNTIME,
  DEMO_HEALTH_TIMEOUT_SECONDS,
  DEMO_HEALTH_EVENT_MAX_AGE_SECONDS,
  DEMO_MCP_ROUTE_PATH,
  DOMAINS,
} from "../common/Constants";
import {
  DemoCollectionTypeInfoMap,
  DEMO_COLLECTION_TYPE_NAMES,
} from "../common/DemoCollections";
import { INDEXING_TABLE_ENV_VAR } from "../common/IndexingTable";
import { HEALTH_TABLE_ENV_VAR } from "../common/HealthTable";

const moduleDirname =
  typeof __dirname === "string"
    ? __dirname
    : Path.dirname(fileURLToPath(import.meta.url));

const OUTPUT_PATH = Path.join(
  moduleDirname,
  "..",
  "..",
  "site-dist",
  "iac",
  "index.yml",
);
const DIR_NAME = Path.dirname(OUTPUT_PATH);
const IDS = {
  PARAMETERS: {
    HOSTED_ZONE_ID: "HostedZoneId",
  },
  COMMON: {
    SSL_CERTIFICATE: "SSLCertificate",
  },
  APP: {
    DEV_CLIENT_DOMAIN: "DevClientDomain",
  },
  API: {
    FILE_STORAGE: "ApiFileStorage",
    GATEWAY: "APIGateway",
    FUNCTION: "APIFunction",
  },
};
/** Demo template, also inspected by the collection-scope integration regression. */
export const IaC = new SimpleCFT({
  AWSTemplateFormatVersion: "2010-09-09",
  Description: "The Voltra API Demo Backend",
})
  .addParameterGroup({
    Label: "DNS",
    Parameters: {
      [IDS.PARAMETERS.HOSTED_ZONE_ID]: {
        Label: "Hosted Zone ID",
        Type: "String",
        Description: "The Hosted Zone ID for the domain",
      },
    },
  })
  .applyPack(addDNS, {
    id: IDS.APP.DEV_CLIENT_DOMAIN,
    domainName: DOMAINS.APP_LOCAL,
    hostedZoneId: {
      Ref: IDS.PARAMETERS.HOSTED_ZONE_ID,
    },
    recordType: "A",
    resourceRecords: ["127.0.0.1"],
  })
  .applyPack(addSSLCertificate, {
    id: IDS.COMMON.SSL_CERTIFICATE,
    domainName: BASE_DOMAIN,
    hostedZoneId: {
      Ref: IDS.PARAMETERS.HOSTED_ZONE_ID,
    },
  })
  .applyPack(addSecureFileStorage, {
    id: IDS.API.FILE_STORAGE,
    bucketName: DOMAINS.API_FILES,
    shouldDelete: true,
    blockPublicAccess: true,
    cors: {
      CorsRules: [
        {
          AllowedHeaders: ["*"],
          AllowedMethods: ["GET", "PUT", "POST", "DELETE", "HEAD"],
          AllowedOrigins: ["*"],
        },
      ],
    },
  })
  .modify((cft) => {
    for (const typeName of DEMO_COLLECTION_TYPE_NAMES) {
      const primaryField = DemoCollectionTypeInfoMap[typeName].primaryField!;
      cft.applyPack(addDatabase, {
        tableId: `${typeName}Table`,
        attributes: {
          [primaryField]:
            DemoCollectionTypeInfoMap[typeName].fields?.[primaryField]?.type ===
            "number"
              ? "N"
              : "S",
        },
        keys: {
          [primaryField]: "HASH",
        },
      });
    }

    const indexingTableId = "IndexingTable";
    cft.applyPack(addIndexDatabase, {
      tableId: indexingTableId,
    });

    const healthTableId = "HealthTable";
    cft.applyPack(addDatabase, {
      tableId: healthTableId,
      attributes: { id: "S" },
      keys: { id: "HASH" },
    });

    const tables = Object.fromEntries(
      DEMO_COLLECTION_TYPE_NAMES.map((type) => [
        `TABLE_${type.toUpperCase()}`,
        { Ref: `${type}Table` },
      ]),
    );
    const dataEnvironment = {
      NODE_OPTIONS: "--enable-source-maps",
      ...tables,
      [INDEXING_TABLE_ENV_VAR]: { Ref: indexingTableId },
      [HEALTH_TABLE_ENV_VAR]: { Ref: healthTableId },
    };
    cft.applyPack(addCloudFunction, {
      id: IDS.API.FUNCTION,
      environment: {
        Variables: {
          ...dataEnvironment,
          CLIENT_ORIGIN: `https://${DOMAINS.APP}`,
          DEV_CLIENT_ORIGIN: `https://${DOMAINS.APP_LOCAL}:4321`,
          S3_API_BUCKET_NAME: { Ref: IDS.API.FILE_STORAGE },
        },
      },
      runtime: DEMO_LAMBDA_RUNTIME,
      memorySize: 512,
    });
    cft.applyPack(addCloudFunction, {
      id: "DemoHealthFunction",
      environment: { Variables: dataEnvironment },
      handler: "index.healthHandler",
      code: {
        ZipFile:
          'exports.healthHandler = async () => { throw new Error("Demo Health worker code is not activated"); };',
      },
      runtime: DEMO_LAMBDA_RUNTIME,
      memorySize: 512,
      timeout: DEMO_HEALTH_TIMEOUT_SECONDS,
      policies: [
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
                Resource: DEMO_COLLECTION_TYPE_NAMES.map((type) => ({
                  "Fn::GetAtt": [`${type}Table`, "Arn"],
                })),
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
                  { "Fn::GetAtt": [indexingTableId, "Arn"] },
                  { "Fn::Sub": "${IndexingTable.Arn}/index/*" },
                  { "Fn::GetAtt": [healthTableId, "Arn"] },
                ],
              },
            ],
          },
        },
      ],
    });
    cft.patch({
      Resources: {
        DemoHealthFunction: { Properties: { ReservedConcurrentExecutions: 1 } },
        DemoHealthSchedule: {
          Type: "AWS::Events::Rule",
          Properties: {
            ScheduleExpression: "rate(15 minutes)",
            State: "ENABLED",
            Targets: [
              {
                Arn: { "Fn::GetAtt": ["DemoHealthFunction", "Arn"] },
                Id: "Health",
                Input: JSON.stringify(DEMO_HEALTH_EVENT),
                RetryPolicy: {
                  MaximumEventAgeInSeconds: DEMO_HEALTH_EVENT_MAX_AGE_SECONDS,
                  MaximumRetryAttempts: 0,
                },
              },
            ],
          },
        },
        DemoHealthInvocation: {
          Type: "AWS::Lambda::Permission",
          Properties: {
            Action: "lambda:InvokeFunction",
            FunctionName: { Ref: "DemoHealthFunction" },
            Principal: "events.amazonaws.com",
            SourceArn: { "Fn::GetAtt": ["DemoHealthSchedule", "Arn"] },
          },
        },
        DemoHealthAsync: {
          Type: "AWS::Lambda::EventInvokeConfig",
          Properties: {
            FunctionName: { Ref: "DemoHealthFunction" },
            Qualifier: "$LATEST",
            MaximumEventAgeInSeconds: DEMO_HEALTH_EVENT_MAX_AGE_SECONDS,
            MaximumRetryAttempts: 0,
          },
        },
      },
    });
  })
  .applyPack(addGateway, {
    id: IDS.API.GATEWAY,
    domainName: DOMAINS.API,
    certificateArn: {
      Ref: IDS.COMMON.SSL_CERTIFICATE,
    },
    cloudFunction: {
      id: IDS.API.FUNCTION,
      region: "us-east-1",
    },
    hostedZoneId: {
      Ref: IDS.PARAMETERS.HOSTED_ZONE_ID,
    },
  })
  .patch({
    Outputs: {
      APIFunctionName: {
        Description: "AWS Lambda function name for the Voltra demo API.",
        Value: {
          Ref: IDS.API.FUNCTION,
        },
      },
      DemoHealthFunctionName: {
        Description:
          "AWS Lambda function for the trusted scheduled demo Health pass.",
        Value: { Ref: "DemoHealthFunction" },
      },
      MCPDemoEndpoint: {
        Description: "Public read-only MCP endpoint for the Voltra demo API.",
        Value: `https://${DOMAINS.API}${DEMO_MCP_ROUTE_PATH}`,
      },
      HealthMCPDemoEndpoint: {
        Description:
          "Public non-destructive MCP endpoint for bounded Voltra Health previews.",
        Value: `https://${DOMAINS.API}${DEMO_HEALTH_MCP_ROUTE_PATH}`,
      },
    },
  });

if (!FS.existsSync(DIR_NAME)) {
  FS.mkdirSync(DIR_NAME, { recursive: true });
}

FS.writeFileSync(OUTPUT_PATH, IaC.toYAML(), "utf8");
