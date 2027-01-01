export const DEMO_ORM_ROUTE_PATH = "/db";
export const DEMO_MCP_ROUTE_PATH = "/mcp";
export const DEMO_HEALTH_MCP_ROUTE_PATH = "/health-mcp";
export const BASE_DOMAIN = "voltra.app";
export const DOMAINS = {
  APP: `docs.${BASE_DOMAIN}`,
  APP_LOCAL: `docs-local.${BASE_DOMAIN}`,
  API: `api.${BASE_DOMAIN}`,
  API_FILES: `api-files.${BASE_DOMAIN}`,
};

/** Event accepted by the dedicated Health worker through its IAM-only handler. */
export const DEMO_HEALTH_EVENT = { voltraScheduledHealth: true } as const;
export const DEMO_HEALTH_RUNTIME = "nodejs24.x";
export const DEMO_HEALTH_TIMEOUT_SECONDS = 120;
export const DEMO_HEALTH_EVENT_MAX_AGE_SECONDS = 300;

/** Read-only direct invocation used by the deployment readiness check. */
export const DEMO_READINESS_EVENT = { voltraReadiness: true } as const;
