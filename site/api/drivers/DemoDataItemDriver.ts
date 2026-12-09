import { DynamoDBDataItemDBDriver } from "../../../src/api/ORM/drivers/DynamoDBDataItemDBDriver";
import { ddbClient } from "../ddbClient";

/** Demo canonical IO shares the SDK client used by its indexes and bounded diagnostics. */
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
