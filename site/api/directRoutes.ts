import {
  addRoutesToRouteMap,
  type NormalizedCloudFunctionEventData,
  type RouteMap,
} from "../../src/api";
import { DEMO_READINESS_EVENT } from "../common/Constants";
import { handlePrivateSupport } from "../testing/drivers/nativeSupport";
import {
  isPrivateSupportEvent,
  type SupportRequest,
} from "../testing/privateEvent";
import { readDemoListReadiness } from "./readiness";
import { DEMO_ORM_CONFIG } from "./routeMap";

declare const __VOLTRA_DEPLOYED_REVISION__: string;

const READINESS_PATH = "/voltraReadiness";
const SUPPORT_PATH = "/voltraLiveE2E";

/** Adapt only the exact direct Lambda envelopes to internal router inputs. */
export const getDirectDemoEvent = (
  event: unknown,
): NormalizedCloudFunctionEventData | undefined => {
  if (
    !event ||
    typeof event !== "object" ||
    Array.isArray(event) ||
    Object.keys(event).length !== 1
  )
    return undefined;

  const request = event as Record<string, unknown>;
  if (
    Object.hasOwn(request, "voltraReadiness") &&
    request.voltraReadiness === DEMO_READINESS_EVENT.voltraReadiness
  ) {
    return {
      path: READINESS_PATH,
      method: "POST",
      body: [],
      headers: {},
      authInfo: {},
    };
  }
  if (isPrivateSupportEvent(event)) {
    return {
      path: SUPPORT_PATH,
      method: "POST",
      body: [event],
      headers: {},
      authInfo: {},
    };
  }
  return undefined;
};

/**
 * Routes admitted by Lambda IAM and the direct envelope check. They require no
 * application user and are kept entirely separate from the API Gateway map.
 */
export const DIRECT_DEMO_ROUTES: RouteMap = addRoutesToRouteMap({}, [
  {
    path: READINESS_PATH,
    authConfig: { public: true },
    handler: async () => ({
      revision: __VOLTRA_DEPLOYED_REVISION__,
      samples: await readDemoListReadiness(DEMO_ORM_CONFIG),
    }),
  },
  {
    path: SUPPORT_PATH,
    authConfig: { public: true },
    handler: (event: SupportRequest) =>
      handlePrivateSupport(event, __VOLTRA_DEPLOYED_REVISION__),
  },
]);
