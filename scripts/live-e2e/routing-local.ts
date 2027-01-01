import assert from "node:assert/strict";
import type { CloudFunctionResponse } from "../../src/api";
import { DEMO_READINESS_EVENT } from "../../site/common/Constants";
import { LIVE_LIMITS } from "../../site/testing/fixtures";
import type { SupportRequest } from "../../site/testing/privateEvent";

/** Check the exported API handler using the runner's offline SDK double. */
export const verifyDemoRouting = async (
  handler: (event: unknown) => Promise<CloudFunctionResponse>,
  revision: string,
  run: string,
): Promise<void> => {
  const origin = "https://docs.example.invalid";
  const previousOrigin = process.env.CLIENT_ORIGIN;
  process.env.CLIENT_ORIGIN = origin;
  try {
    const http = (path: string, body: unknown = [], httpMethod = "POST") => ({
      path,
      httpMethod,
      body: JSON.stringify(body),
      multiValueHeaders: { Origin: [origin] },
      requestContext: {},
    });
    const ordinary = await handler(http("/revision"));
    assert.equal(ordinary.statusCode, 200);
    assert.equal(JSON.parse(ordinary.body).revision, revision);
    assert.equal(ordinary.headers["Access-Control-Allow-Origin"], origin);
    const protectedRoute = http("/confirmation-protected");
    assert.equal((await handler(protectedRoute)).statusCode, 401);
    assert.equal(
      JSON.parse(
        (
          await handler({
            ...protectedRoute,
            requestContext: {
              authorizer: { claims: { sub: "offline-caller" } },
            },
          })
        ).body,
      ),
      "authenticated",
    );

    const readiness = await handler(DEMO_READINESS_EVENT);
    assert.equal(readiness.statusCode, 200);
    assert.deepEqual(JSON.parse(readiness.body), {
      revision,
      samples: ["Person", "Car"].map((type) => ({
        type,
        primary: "id",
        sampled: 0,
        memberships: 0,
        moreCanonical: false,
      })),
    });
    const request = {
      revision,
      run,
      action: "edges",
      start: LIVE_LIMITS.fixtures - 1,
    } as const;
    const support: SupportRequest = { voltraLiveE2E: request };
    const supported = await handler(support);
    assert.equal(supported.statusCode, 200);
    const result = JSON.parse(supported.body);
    assert.deepEqual(result.value, { count: 0 });
    assert.equal(result.work.requests, 0);
    assert.deepEqual(result.capacityMissingByCommand, {});

    const measuredFailure = await handler({
      voltraLiveE2E: { ...request, action: "absence", start: 0 },
    });
    assert.equal(measuredFailure.statusCode, 200);
    const measured = JSON.parse(measuredFailure.body);
    assert.deepEqual(measured.value, {
      supportError: "Error:UNRESERVED_MUTATION_TARGET",
    });
    assert.ok(measured.work.requests > 0);

    const failed = await handler({ voltraLiveE2E: { ...request, start: -1 } });
    assert.equal(failed.statusCode, 500);
    assert.deepEqual(JSON.parse(failed.body), {
      status: "Internal Server Error",
      message: "INVALID_TEST_POSITION",
    });

    for (const [path, envelope] of [
      ["/voltraReadiness", DEMO_READINESS_EVENT],
      ["/voltraLiveE2E", support],
    ] as const) {
      const apiGateway = http(path, envelope);
      assert.equal((await handler(apiGateway)).statusCode, 404);
      assert.equal(
        (
          await handler({
            ...apiGateway,
            headers: {
              Authorization: "Bearer offline-test",
              "Mcp-Method": "tools/call",
            },
            queryStringParameters: envelope,
            requestContext: {
              authorizer: {
                claims: { sub: "offline-caller", "cognito:groups": ["admin"] },
              },
            },
            ...envelope,
          })
        ).statusCode,
        404,
      );
      const preflight = await handler(http(path, envelope, "OPTIONS"));
      assert.equal(preflight.body, "OK");
    }
    for (const event of [
      { voltraReadiness: "true" },
      { ...DEMO_READINESS_EVENT, ...support },
      { voltraLiveE2E: [] },
      { voltraLiveE2E: { ...request, action: "unknown" } },
      { voltraLiveE2E: { ...request, start: "0" } },
      { voltraLiveE2E: { ...request, path: "/revision" } },
    ]) {
      assert.equal((await handler(event)).statusCode, 404);
    }
  } finally {
    if (previousOrigin === undefined) delete process.env.CLIENT_ORIGIN;
    else process.env.CLIENT_ORIGIN = previousOrigin;
  }
};
