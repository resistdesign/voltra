import { ItemRelationshipInfoIdentifyingKeys } from "../../common/ItemRelationshipInfoTypes";
import { mergeStringPaths } from "../../common/Routing";
import { TypeInfoORMUpdateOperators } from "../../common/TypeInfoORM";
import type { NormalizedCloudFunctionEventData, Route } from "../Router/Types";
import type { DataItemDBDriver } from "./drivers/common/Types";
import { InMemoryDataItemDBDriver } from "./drivers/InMemoryDataItemDBDriver";
import { InMemoryItemRelationshipDBDriver } from "./drivers/InMemoryItemRelationshipDBDriver";
import {
  getTypeInfoORMRouteMap,
  TYPE_INFO_ORM_API_PATH_METHOD_NAME_MAP,
} from "./ORMRouteMap";
import type { TypeInfoORMServiceConfig } from "./TypeInfoORMService";

const buildConfig = (): TypeInfoORMServiceConfig => ({
  typeInfoMap: {
    Person: {
      primaryField: "id",
      fields: {
        id: {
          type: "string",
          array: false,
          readonly: false,
          optional: false,
          tags: { primaryField: true },
        },
        name: {
          type: "string",
          array: false,
          readonly: false,
          optional: false,
        },
        score: {
          type: "number",
          array: false,
          readonly: false,
          optional: true,
        },
        friend: {
          type: "string",
          array: true,
          readonly: false,
          optional: true,
          typeReference: "Person",
        },
      },
    },
  },
  getDriver: () =>
    new InMemoryDataItemDBDriver({
      tableName: "TestItems",
      uniquelyIdentifyingFieldName: "id",
    }),
  getRelationshipDriver: () =>
    new InMemoryItemRelationshipDBDriver({
      tableName: "Relationships",
      uniquelyIdentifyingFieldName: ItemRelationshipInfoIdentifyingKeys.id,
    }),
});
const eventData: NormalizedCloudFunctionEventData = {
  authInfo: { userId: "user-1" },
  headers: {},
  method: "POST",
  path: "/create",
  body: {},
};

const getHandlerFactory = (route: Route) => {
  if ("handlerFactory" in route && route.handlerFactory) {
    return route.handlerFactory;
  }
  throw new Error("Missing handler factory.");
};

export const runORMRouteMapScenario = () => {
  const config = buildConfig();
  const routeMap = getTypeInfoORMRouteMap(config);
  const routePaths = Object.keys(routeMap).sort();
  const createPath = mergeStringPaths("", "create");
  const createRoute = routeMap[createPath];
  const createHandlerFactory = getHandlerFactory(createRoute);
  const handler1 = createHandlerFactory(eventData);
  const handler2 = createHandlerFactory(eventData);

  const customAuthConfig = { public: true };
  const routeMapWithAuth = getTypeInfoORMRouteMap(config, customAuthConfig);

  return {
    routePaths,
    expectedRoutePaths: Object.keys(TYPE_INFO_ORM_API_PATH_METHOD_NAME_MAP)
      .map((path) => mergeStringPaths("", path))
      .sort(),
    defaultAuthConfig: routeMap[createPath].authConfig,
    customAuthConfig: routeMapWithAuth[createPath].authConfig,
    handlerIsFunction: typeof handler1 === "function",
    handlerStable: handler1 === handler2,
  };
};
export const runORMRouteMapExplicitHandlerArgumentScenario = async () => {
  const buildRouteMaps = () => {
    const baseTypeInfoMap = buildConfig().typeInfoMap;
    const personTypeInfo = baseTypeInfoMap.Person;

    if (!personTypeInfo) {
      throw new Error("Missing Person type info.");
    }

    const personFields = personTypeInfo.fields;

    if (!personFields?.name) {
      throw new Error("Missing Person.name field.");
    }

    const personNameField = personFields.name;
    const typeInfoMap = {
      ...baseTypeInfoMap,
      Person: {
        ...personTypeInfo,
        fields: {
          ...personFields,
          name: {
            ...personNameField,
            optional: true,
          },
        },
      },
    };
    const itemDriver = new InMemoryDataItemDBDriver({
      tableName: "ExplicitHandlerItems",
      uniquelyIdentifyingFieldName: "id",
    });
    const relationshipDriver = new InMemoryItemRelationshipDBDriver({
      tableName: "ExplicitHandlerRelationships",
      uniquelyIdentifyingFieldName: ItemRelationshipInfoIdentifyingKeys.id,
    });
    const config: TypeInfoORMServiceConfig = {
      typeInfoMap,
      getDriver: () => itemDriver as DataItemDBDriver<any, any>,
      getRelationshipDriver: () => relationshipDriver,
    };
    const routeMap = getTypeInfoORMRouteMap(config);

    return {
      config,
      routeMap,
    };
  };
  const runFlow = async (
    routeMap: Record<string, Route>,
    expectedScoreAfterUpdate: number,
  ) => {
    const createPath = mergeStringPaths("", "create");
    const readPath = mergeStringPaths("", "read");
    const updatePath = mergeStringPaths("", "update");
    const deletePath = mergeStringPaths("", "delete");
    const listPath = mergeStringPaths("", "list");
    const createRelationshipPath = mergeStringPaths("", "create-relationship");
    const deleteRelationshipPath = mergeStringPaths("", "delete-relationship");
    const listRelationshipsPath = mergeStringPaths("", "list-relationships");
    const createHandler = getHandlerFactory(routeMap[createPath])(eventData);
    const readHandler = getHandlerFactory(routeMap[readPath])(eventData);
    const updateHandler = getHandlerFactory(routeMap[updatePath])(eventData);
    const deleteHandler = getHandlerFactory(routeMap[deletePath])(eventData);
    const listHandler = getHandlerFactory(routeMap[listPath])(eventData);
    const createRelationshipHandler = getHandlerFactory(
      routeMap[createRelationshipPath],
    )(eventData);
    const deleteRelationshipHandler = getHandlerFactory(
      routeMap[deleteRelationshipPath],
    )(eventData);
    const listRelationshipsHandler = getHandlerFactory(
      routeMap[listRelationshipsPath],
    )(eventData);
    const personAId = await createHandler("Person", {
      name: "Alice",
      score: 5,
    });
    const personBId = await createHandler("Person", { name: "Bob" });
    const relationshipItem = {
      fromTypeName: "Person",
      fromTypeFieldName: "friend",
      fromTypePrimaryFieldValue: personAId,
      toTypePrimaryFieldValue: personBId,
    };
    const updateResult = await updateHandler(
      "Person",
      {
        id: personAId,
        name: "Alice Updated",
        score: 2,
      },
      {
        fieldOperators: {
          score: TypeInfoORMUpdateOperators.NUMBER.INCREMENT,
        },
      },
    );
    const updatedPerson = await readHandler("Person", personAId, [
      "name",
      "score",
    ]);
    const createRelationshipResult =
      await createRelationshipHandler(relationshipItem);
    const listRelationshipsBeforeDelete = await listRelationshipsHandler({
      relationshipItemOrigin: {
        fromTypeName: "Person",
        fromTypeFieldName: "friend",
        fromTypePrimaryFieldValue: personAId,
      },
      itemsPerPage: 5,
    });
    const deleteRelationshipResult =
      await deleteRelationshipHandler(relationshipItem);
    const listRelationshipsAfterDelete = await listRelationshipsHandler({
      relationshipItemOrigin: {
        fromTypeName: "Person",
        fromTypeFieldName: "friend",
        fromTypePrimaryFieldValue: personAId,
      },
      itemsPerPage: 5,
    });
    const deletePersonResult = await deleteHandler("Person", personBId);

    return {
      hasPersonAId: !!personAId,
      hasPersonBId: !!personBId,
      updateResult,
      updatedName: updatedPerson.name,
      updatedScore: updatedPerson.score,
      scoreMatchesExpectation: updatedPerson.score === expectedScoreAfterUpdate,
      createRelationshipResult,
      listRelationshipsBeforeDeleteCount:
        listRelationshipsBeforeDelete.items.length,
      deleteRelationshipResult,
      listRelationshipsAfterDeleteCount:
        listRelationshipsAfterDelete.items.length,
      deletePersonResult,
    };
  };
  const { config, routeMap } = buildRouteMaps();
  const withoutOperatorsItemDriver = new InMemoryDataItemDBDriver({
    tableName: "ExplicitHandlerNoOperatorsItems",
    uniquelyIdentifyingFieldName: "id",
  });
  const withoutOperatorsRelationshipDriver =
    new InMemoryItemRelationshipDBDriver({
      tableName: "ExplicitHandlerNoOperatorsRelationships",
      uniquelyIdentifyingFieldName: ItemRelationshipInfoIdentifyingKeys.id,
    });
  const routeMapWithoutOperators = getTypeInfoORMRouteMap(
    {
      ...config,
      getDriver: () => withoutOperatorsItemDriver as DataItemDBDriver<any, any>,
      getRelationshipDriver: () => withoutOperatorsRelationshipDriver,
    },
    undefined,
    { allowUpdateFieldOperators: false },
  );
  const standard = await runFlow(routeMap, 7);
  const withoutOperators = await runFlow(routeMapWithoutOperators, 2);

  return {
    standard,
    withoutOperators,
  };
};
