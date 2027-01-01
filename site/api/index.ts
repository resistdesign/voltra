import {
  AWS,
  IndexQueryErrorCode,
  handleCloudFunctionEvent,
  type CloudFunctionResponse,
} from "../../src/api";
import {
  ERROR_MESSAGE_CONSTANTS,
  PRIMITIVE_ERROR_MESSAGE_CONSTANTS,
  TypeInfoORMServiceError,
} from "../../src/common";
import { DEMO_ORM_CONFIG, ROUTE_MAP_WITH_DB } from "./routeMap";
import { handlePrivateSupport } from "../testing/drivers/nativeSupport";
import { isPrivateSupportEvent } from "../testing/privateEvent";
import { demoHealthStore } from "./health";
import { createDemoHealthHandler } from "./healthPass";
import { readDemoListReadiness } from "./readiness";

import { DEMO_READINESS_EVENT } from "../common/Constants";

declare const __VOLTRA_DEPLOYED_REVISION__: string;

const allowedErrors = new Set<string>([
  ...Object.values(PRIMITIVE_ERROR_MESSAGE_CONSTANTS),
  ...Object.values(ERROR_MESSAGE_CONSTANTS),
  ...Object.values(TypeInfoORMServiceError),
  ...Object.values(IndexQueryErrorCode),
]);

/**
 * Filters errors to determine whether they are safe to return to clients.
 */
const allowClientError = (error: unknown): boolean => {
  const errorCode = (() => {
    if (typeof error === "string") {
      return error;
    }

    if (error && typeof error === "object") {
      if (typeof (error as any).code === "string") return (error as any).code;

      if (typeof (error as any).error?.code === "string")
        return (error as any).error.code;

      if ("error" in error && typeof (error as any).error === "string") {
        return (error as any).error as string;
      }

      if ("message" in error && typeof (error as any).message === "string") {
        return (error as any).message as string;
      }
    }

    return undefined;
  })();

  return typeof errorCode === "string" && allowedErrors.has(errorCode);
};

/**
 * Cloud function entrypoint that delegates to the shared router and route map.
 */
export const handler = async (event: any): Promise<CloudFunctionResponse> => {
  if (
    event &&
    Object.keys(event).length === 1 &&
    event.voltraReadiness === DEMO_READINESS_EVENT.voltraReadiness
  ) {
    const samples = await readDemoListReadiness(DEMO_ORM_CONFIG);
    return {
      statusCode: 200,
      headers: {},
      body: JSON.stringify({ revision: __VOLTRA_DEPLOYED_REVISION__, samples }),
    };
  }
  if (isPrivateSupportEvent(event)) {
    const result = await handlePrivateSupport(
      event,
      __VOLTRA_DEPLOYED_REVISION__,
    );
    return { statusCode: 200, headers: {}, body: JSON.stringify(result) };
  }
  return handleCloudFunctionEvent(
    event,
    AWS.normalizeCloudFunctionEvent,
    ROUTE_MAP_WITH_DB,
    [
      process.env.CLIENT_ORIGIN as string,
      process.env.DEV_CLIENT_ORIGIN as string,
    ],
    allowClientError,
    false, // Keep fixture values and raw cursor arguments out of cloud logs.
  );
};

/** Handler for the IAM-only scheduled worker. */
export const healthHandler = createDemoHealthHandler(
  DEMO_ORM_CONFIG,
  demoHealthStore,
);
