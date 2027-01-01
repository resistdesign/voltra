import {
  AWS,
  handleCloudFunctionEvent,
  type CloudFunctionEventTransformer,
  type CloudFunctionResponse,
} from "../../src/api";
import { allowClientError } from "./clientErrors";
import { DIRECT_DEMO_ROUTES, getDirectDemoEvent } from "./directRoutes";
import { DEMO_ORM_CONFIG, ROUTE_MAP_WITH_DB } from "./routeMap";
import { demoHealthStore } from "./health";
import { createDemoHealthHandler } from "./healthPass";

/** Route API Gateway requests and separately admitted direct Lambda requests. */
export const handler = (event: unknown): Promise<CloudFunctionResponse> => {
  const direct = getDirectDemoEvent(event);
  const transform: CloudFunctionEventTransformer = direct
    ? () => direct
    : AWS.normalizeCloudFunctionEvent;
  return handleCloudFunctionEvent(
    event,
    transform,
    direct ? DIRECT_DEMO_ROUTES : ROUTE_MAP_WITH_DB,
    direct
      ? []
      : [
          process.env.CLIENT_ORIGIN as string,
          process.env.DEV_CLIENT_ORIGIN as string,
        ],
    direct ? undefined : allowClientError,
    false, // Keep fixture values and raw cursor arguments out of cloud logs.
  );
};

/** Handler for the IAM-only scheduled worker. */
export const healthHandler = createDemoHealthHandler(
  DEMO_ORM_CONFIG,
  demoHealthStore,
);
