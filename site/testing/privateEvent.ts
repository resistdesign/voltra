export type SupportRequest = {
  voltraLiveE2E: {
    revision: string;
    run: string;
    action:
      | "seed"
      | "edges"
      | "cleanup"
      | "diagnostics"
      | "absence"
      | "negativeEvidence";
    start?: number;
  };
};
/** No HTTP shape is accepted, even if its body contains an otherwise valid support request. */
export function isPrivateSupportEvent(event: any): event is SupportRequest {
  return (
    !!event &&
    Object.keys(event).length === 1 &&
    !!event.voltraLiveE2E &&
    typeof event.voltraLiveE2E === "object"
  );
}
