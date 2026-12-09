import { DynamoDBDataItemDBDriver } from "../../../src/api/ORM/drivers/DynamoDBDataItemDBDriver";
import { ddbClient } from "../ddbClient";

/**
 * VOLTRA TESTING ONE-OFF ONLY — NOT RECOMMENDED DRIVER USAGE.
 *
 * This demo-specific subclass exists solely for Voltra's own confirmation tests:
 * it supplies deterministic fixture identities and shares the measured SDK client.
 * It is not an application example or a recommended way to use or extend a Driver.
 * Applications should instantiate the standard DynamoDBDataItemDBDriver with its
 * supported configuration. Do not copy this protected-client replacement pattern.
 */
export class DemoDataItemDriver extends DynamoDBDataItemDBDriver<any, string> {
  constructor(
    tableName: string,
    primaryField: string,
    callerSuppliesIdentity: boolean,
  ) {
    super({
      tableName,
      uniquelyIdentifyingFieldName: primaryField,
      ...(callerSuppliesIdentity
        ? {
            generateUniqueIdentifier: (item: Record<string, any>) =>
              item[primaryField],
          }
        : {}),
    });
    this.dynamoDBClient = ddbClient;
  }
}
