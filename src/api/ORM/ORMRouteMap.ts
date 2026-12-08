/** Generated ORM routes are broad trusted data surfaces. Applications own caller-specific authorization. */
import type { TypeInfoORMAPI } from "../../common/TypeInfoORM";
import { addRouteToRouteMap } from "../Router";
import type { RouteAuthConfig, RouteHandler, RouteMap } from "../Router/Types";
import {
  TypeInfoORMService,
  type TypeInfoORMServiceConfig,
} from "./TypeInfoORMService";
/** Options for generated update handlers. */
export type TypeInfoORMRouteMapConfig = { allowUpdateFieldOperators?: boolean };
/**
 * A map of Type Info ORM API paths to method names.
 * */
export const TYPE_INFO_ORM_API_PATH_METHOD_NAME_MAP: Record<
  string,
  keyof TypeInfoORMAPI
> = {
  "create-relationship": "createRelationship",
  "delete-relationship": "deleteRelationship",
  "list-relationships": "listRelationships",
  "list-related-items": "listRelatedItems",
  create: "create",
  read: "read",
  update: "update",
  delete: "delete",
  list: "list",
};

/** Bind configured TypeInfo operations to RPC routes. Authentication is not row/field authorization.
 * Use purpose-built trusted handlers for tenant, ownership and disclosure policies. */
export const getTypeInfoORMRouteMap = (
  config: TypeInfoORMServiceConfig,
  authConfig: RouteAuthConfig = { anyAuthorized: true },
  options: TypeInfoORMRouteMapConfig = {},
): RouteMap => {
  const orm = new TypeInfoORMService(config);
  let routes: RouteMap = {};
  for (const [path, method] of Object.entries(
    TYPE_INFO_ORM_API_PATH_METHOD_NAME_MAP,
  )) {
    const handler: RouteHandler =
      method === "update" && options.allowUpdateFieldOperators === false
        ? (typeName, item) => orm.update(typeName, item)
        : (orm[method] as RouteHandler);
    routes = addRouteToRouteMap(routes, {
      path,
      authConfig,
      handlerFactory: () => handler,
    });
  }
  return routes;
};
