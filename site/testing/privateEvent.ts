const supportActions = [
  "seed",
  "edges",
  "cleanup",
  "diagnostics",
  "absence",
  "negativeEvidence",
] as const;

export type SupportRequest = {
  voltraLiveE2E: {
    revision: string;
    run: string;
    action: (typeof supportActions)[number];
    start?: number;
  };
};

/** Match a supported fixture action before it reaches the operation. */
export const isSupportAction = (
  value: unknown,
): value is SupportRequest["voltraLiveE2E"]["action"] =>
  supportActions.some((action) => action === value);

/** Accept only the direct support envelope and its defined request fields. */
export const isPrivateSupportEvent = (
  event: unknown,
): event is SupportRequest => {
  if (
    !event ||
    typeof event !== "object" ||
    !("voltraLiveE2E" in event) ||
    !Object.hasOwn(event, "voltraLiveE2E") ||
    Object.keys(event).length !== 1
  )
    return false;

  const request = event.voltraLiveE2E;
  if (!request || typeof request !== "object" || Array.isArray(request))
    return false;

  const fields = Object.keys(request);
  const { revision, run, action, start } = request as Record<string, unknown>;
  return (
    fields.includes("revision") &&
    fields.includes("run") &&
    fields.includes("action") &&
    fields.every((key) =>
      ["revision", "run", "action", "start"].includes(key),
    ) &&
    typeof revision === "string" &&
    typeof run === "string" &&
    isSupportAction(action) &&
    (start === undefined || typeof start === "number")
  );
};
