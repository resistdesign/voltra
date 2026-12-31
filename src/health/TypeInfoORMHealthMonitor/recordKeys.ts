import type { DocId } from "../../api/Indexing/Types";
import type { HealthRecord } from "../Types";

export const orphanFindingId = (typeName: string, docId: DocId): string =>
  `health:finding:orphan:${encodeURIComponent(typeName)}:${encodeURIComponent(
    JSON.stringify([typeof docId, docId]),
  )}`;

export const compactHealthKeyHash = (value: string): string => {
  let left = 0x811c9dc5;
  let right = 0x9e3779b9;

  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    left = Math.imul(left ^ code, 0x01000193);
    right = Math.imul(right ^ code, 0x85ebca6b);
  }

  return `${(left >>> 0).toString(16).padStart(8, "0")}${(right >>> 0)
    .toString(16)
    .padStart(8, "0")}`;
};

export const operationStatsIdentity = (record: HealthRecord): string =>
  JSON.stringify([
    record.typeName ?? "",
    record.operation ?? "",
    typeof record.data?.queryFingerprint === "string"
      ? record.data.queryFingerprint
      : "",
  ]);

export const operationStatsId = (record: HealthRecord): string =>
  `health:stats:operation:${compactHealthKeyHash(
    operationStatsIdentity(record),
  )}`;

export const operationFindingId = (statsId: string): string =>
  `health:finding:operation:${statsId.slice("health:stats:operation:".length)}`;

export const missingIndexFindingId = (
  typeName: string,
  primaryFieldValue: string | number | boolean | null,
): string =>
  `health:finding:missing-index:${encodeURIComponent(
    typeName,
  )}:${compactHealthKeyHash(
    JSON.stringify([typeof primaryFieldValue, primaryFieldValue]),
  )}`;

export const inspectionCapabilityFindingId = (
  typeName: string,
  capability: "structured" | "text",
): string =>
  `health:finding:index-inspection:${encodeURIComponent(
    typeName,
  )}:${capability}`;
