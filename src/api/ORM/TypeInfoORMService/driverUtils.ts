/** Internal driver utils for TypeInfoORMService. */

import { TypeInfoORMServiceError } from "../../../common/TypeInfoORM";
import { TypeInfoDataItem } from "../../../common/TypeParsing/TypeInfo";
import {
  DataItemDBDriver,
  IndexingRelationshipDriver,
  ItemRelationshipDBDriver,
} from "../drivers";
import type { ORMServiceContext } from "./ServiceContext";

type RequiredDataItemDBDriverMethodName =
  | "createItem"
  | "readItem"
  | "updateItem"
  | "deleteItem"
  | "listItems";

/**
 * Wrap a driver method to attach extra fields to thrown errors.
 * @returns Wrapped driver method with extended error data.
 * */
export const getDriverMethodWithModifiedError = <
  ItemType extends TypeInfoDataItem,
  UniquelyIdentifyingFieldName extends keyof ItemType,
  DriverMethodNameType extends RequiredDataItemDBDriverMethodName,
  MethodType extends (...args: any[]) => any = DataItemDBDriver<
    ItemType,
    UniquelyIdentifyingFieldName
  >[DriverMethodNameType],
>(
  /**
   * Extra fields to attach to thrown errors.
   */
  extendedData: Record<any, any>,
  /**
   * Driver instance containing the method.
   */
  driver: DataItemDBDriver<ItemType, UniquelyIdentifyingFieldName>,
  /**
   * Driver method name to wrap.
   */
  driverMethodName: DriverMethodNameType,
): MethodType =>
  ((...args: Parameters<MethodType>): Promise<any> => {
    try {
      return (driver[driverMethodName] as (...args: any[]) => Promise<any>)(
        ...(args as Parameters<MethodType>),
      ) as Promise<any>;
    } catch (error: any) {
      throw {
        ...(error as Record<any, any>),
        ...extendedData,
      };
    }
  }) as MethodType;

/** Wrap canonical CRUD/list driver methods with resource error context. */
export const getWrappedDriverWithExtendedErrorData = <
  ItemType extends TypeInfoDataItem,
  UniquelyIdentifyingFieldName extends keyof ItemType,
>(
  /**
   * Driver instance to wrap.
   */
  driver: DataItemDBDriver<ItemType, UniquelyIdentifyingFieldName>,
  /**
   * Extra fields to attach to thrown errors.
   */
  extendedData: Record<any, any>,
): DataItemDBDriver<ItemType, UniquelyIdentifyingFieldName> => {
  const driverMethodList: RequiredDataItemDBDriverMethodName[] = [
    "createItem",
    "readItem",
    "updateItem",
    "deleteItem",
    "listItems",
  ];
  const driverWrapper: DataItemDBDriver<any, any> = {} as DataItemDBDriver<
    any,
    any
  >;

  for (const dM of driverMethodList) {
    driverWrapper[dM] = getDriverMethodWithModifiedError(
      extendedData,
      driver,
      dM,
    );
  }

  if (driver.listItemsByIdentity)
    driverWrapper.listItemsByIdentity = driver.listItemsByIdentity.bind(driver);
  if (driver.readItemStronglyConsistent)
    driverWrapper.readItemStronglyConsistent =
      driver.readItemStronglyConsistent.bind(driver);
  if (driver.deleteItemIfUnchanged)
    driverWrapper.deleteItemIfUnchanged =
      driver.deleteItemIfUnchanged.bind(driver);
  if (driver.readItems) driverWrapper.readItems = driver.readItems.bind(driver);
  return driverWrapper;
};

export const getDriverInternal = (
  service: ORMServiceContext,
  /**
   * Type name used to resolve the driver.
   */
  typeName: string,
): DataItemDBDriver<any, any> => {
  const driver = service.config.getDriver(typeName);

  if (!driver) {
    throw new Error(TypeInfoORMServiceError.INVALID_DRIVER);
  }

  return getWrappedDriverWithExtendedErrorData(driver, { typeName });
};

export const getRelationshipDriverInternal = (
  service: ORMServiceContext,
  /**
   * Type name used to resolve the relationship driver.
   */
  typeName: string,
  /**
   * Field name used to resolve the relationship driver.
   */
  fieldName: string,
): ItemRelationshipDBDriver => {
  if (!service.config.getRelationshipDriver) {
    throw new Error(TypeInfoORMServiceError.NO_RELATIONSHIP_DRIVERS_SUPPLIED);
  }

  const driver = service.config.getRelationshipDriver();

  if (!driver) {
    throw new Error(TypeInfoORMServiceError.INVALID_RELATIONSHIP_DRIVER);
  }

  const wrapped: ItemRelationshipDBDriver =
    getWrappedDriverWithExtendedErrorData(driver, { typeName, fieldName });
  if (driver.listRelationshipMembers)
    wrapped.listRelationshipMembers = driver.listRelationshipMembers.bind(driver);
  if (driver.listIncidentRelationships)
    wrapped.listIncidentRelationships =
      driver.listIncidentRelationships.bind(driver);
  if (driver.inspectRelationshipEndpointIndex)
    wrapped.inspectRelationshipEndpointIndex =
      driver.inspectRelationshipEndpointIndex.bind(driver);
  return wrapped;
};

/**
 * @returns Indexing relationship driver for relation indexing.
 */
export const getIndexingRelationshipDriverInternal = (
  service: ORMServiceContext,
): IndexingRelationshipDriver => {
  if (!service.config.indexing?.relations) {
    throw new Error(TypeInfoORMServiceError.INVALID_RELATIONSHIP_DRIVER);
  }

  if (!service.indexingRelationshipDriver) {
    service.indexingRelationshipDriver = new IndexingRelationshipDriver(
      service.config.indexing.relations,
    );
  }

  return service.indexingRelationshipDriver;
};
