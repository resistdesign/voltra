/** Internal observability for TypeInfoORMService. */

import { type IndexSearchDiagnostics } from "../../Indexing/query";
import type { ORMServiceContext } from "./ServiceContext";
import type {
  TypeInfoORMOperationName,
  TypeInfoORMOperationObservation,
  TypeInfoORMOperationObserver,
} from "./Types";

/**
 * Emit a public ORM operation observation without impacting runtime behavior.
 */
export const emitOperationObservation = async (
  service: ORMServiceContext,
  event: TypeInfoORMOperationObservation,
): Promise<void> => {
  for (const observer of service.operationObservers) {
    try {
      await observer(event);
    } catch (_error) {
      // Observability hooks must never alter ORM behavior.
    }
  }
};

/**
 * Subscribe to public ORM operation observations.
 *
 * This allows optional systems such as Health to attach to an already
 * configured ORM instance without rebuilding its application configuration.
 *
 * @param observer Observation callback.
 * @returns Function that removes the observer.
 */
export const addOperationObserver = (
  service: ORMServiceContext,
  observer: TypeInfoORMOperationObserver,
): (() => void) => {
  service.operationObservers.add(observer);

  return () => {
    service.operationObservers.delete(observer);
  };
};

/**
 * Resolve a non-sensitive TypeInfo type name from a public ORM argument list.
 */
export const getObservedOperationTypeName = (
  args: unknown[],
): string | undefined => {
  const first = args[0];

  if (typeof first === "string") {
    return first;
  }

  if (typeof first !== "object" || first === null) {
    return undefined;
  }

  const record = first as Record<string, unknown>;
  const typeName = record.typeName ?? record.fromTypeName;

  return typeof typeName === "string" ? typeName : undefined;
};

/**
 * Build a non-sensitive fingerprint for public ORM query shape.
 */
export const getObservedOperationQueryFingerprint = (
  operation: TypeInfoORMOperationName,
  args: unknown[],
): string | undefined => {
  if (operation !== "list") {
    return undefined;
  }

  const config =
    typeof args[1] === "object" && args[1] !== null
      ? (args[1] as Record<string, unknown>)
      : undefined;
  if (!config) {
    return undefined;
  }

  const criteria =
    typeof config.criteria === "object" && config.criteria !== null
      ? (config.criteria as Record<string, unknown>)
      : undefined;
  let describedNodes = 0;
  const describe = (input: unknown, depth = 1): unknown => {
    if (
      ++describedNodes > 128 ||
      !input ||
      typeof input !== "object" ||
      depth > 16
    )
      return "invalid";
    const node = input as Record<string, any>;
    if ("not" in node) return { not: describe(node.not, depth + 1) };
    for (const group of ["and", "or"]) {
      if (Array.isArray(node[group]))
        return {
          [group]: node[group]
            .slice(0, 64)
            .map((child: unknown) => describe(child, depth + 1)),
        };
    }
    return {
      fieldName:
        typeof node.fieldName === "string" ? node.fieldName : undefined,
      operator: typeof node.operator === "string" ? node.operator : undefined,
      operand: Array.isArray(node.valueOptions)
        ? `options:${node.valueOptions.length}`
        : "value" in node
          ? "value"
          : "none",
    };
  };
  const sortFields = Array.isArray(config.sortFields)
    ? config.sortFields.map((sortField) => {
        const value =
          typeof sortField === "object" && sortField !== null
            ? (sortField as Record<string, unknown>)
            : {};

        return {
          field: typeof value.field === "string" ? value.field : undefined,
          reverse: value.reverse === true,
        };
      })
    : [];
  const selectedFields = Array.isArray(args[2])
    ? [...args[2]]
        .filter((field): field is string => typeof field === "string")
        .sort()
    : undefined;

  return JSON.stringify({
    criteria: describe(criteria),
    sortFields,
    itemsPerPage:
      typeof config.itemsPerPage === "number" ? config.itemsPerPage : undefined,
    selectedFields,
  });
};

/**
 * Wrap one public ORM method with lightweight duration/result observation.
 */
export const wrapObservedOperation =
  <Args extends unknown[], Result>(
    service: ORMServiceContext,
    operation: TypeInfoORMOperationName,
    target: (...args: Args) => Promise<Result>,
  ): ((...args: Args) => Promise<Result>) =>
  async (...args: Args): Promise<Result> => {
    const startedAt = Date.now();

    try {
      const result = await target(...args);
      const resultCount =
        typeof result === "object" &&
        result !== null &&
        "items" in result &&
        Array.isArray((result as { items?: unknown }).items)
          ? (result as { items: unknown[] }).items.length
          : undefined;

      const queryFingerprint = getObservedOperationQueryFingerprint(
        operation,
        args,
      );
      await emitOperationObservation(service, {
        operation,
        typeName: getObservedOperationTypeName(args),
        startedAt,
        durationMs: Math.max(0, Date.now() - startedAt),
        success: true,
        ...(resultCount !== undefined ? { resultCount } : {}),
        ...(queryFingerprint ? { queryFingerprint } : {}),
      });

      return result;
    } catch (error) {
      const queryFingerprint = getObservedOperationQueryFingerprint(
        operation,
        args,
      );
      await emitOperationObservation(service, {
        operation,
        typeName: getObservedOperationTypeName(args),
        startedAt,
        durationMs: Math.max(0, Date.now() - startedAt),
        success: false,
        ...(queryFingerprint ? { queryFingerprint } : {}),
      });
      throw error;
    }
  };

/**
 * Emit list routing decision observability events without impacting runtime behavior.
 */
export const emitListRoutingDecision = (
  service: ORMServiceContext,
  /**
   * Type being listed.
   */
  typeName: string,
  /**
   * Selected routing path.
   */
  path: "indexed" | "fullScanCompare" | "canonicalDriverList",
  /**
   * Why this path was selected.
   */
  reason:
    | "indexedExpression"
    | "noCriteria"
    | "criteriaWithoutIndexedPath"
    | "indexedPathFailedOrUnsupported",
  /**
   * Number of criteria considered.
   */
  criteriaCount: number,
  plan?: IndexSearchDiagnostics,
): void => {
  const hook = service.config.indexing?.observability?.onListRoutingDecision;

  if (!hook) {
    return;
  }

  try {
    hook({
      typeName,
      path,
      reason,
      criteriaCount,
      plan,
    });
  } catch (_error) {
    // Observability hooks must never alter ORM behavior.
  }
};

/**
 * Emit structured index write observability events without impacting behavior.
 */
export const emitIndexWrite = (
  service: ORMServiceContext,
  /**
   * Type being indexed.
   */
  typeName: string,
  /**
   * Indexed document id.
   */
  docId: string,
  /**
   * Structured indexing action.
   */
  action: "upsert" | "remove",
  /**
   * Number of indexed fields in the write payload.
   */
  fieldCount: number,
): void => {
  const hook = service.config.indexing?.observability?.onIndexWrite;

  if (!hook) {
    return;
  }

  try {
    hook({ typeName, docId, action, fieldCount });
  } catch (_error) {
    // Observability hooks must never alter ORM behavior.
  }
};
