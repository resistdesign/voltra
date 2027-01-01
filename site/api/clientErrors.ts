import { IndexQueryErrorCode } from "../../src/api";
import {
  ERROR_MESSAGE_CONSTANTS,
  PRIMITIVE_ERROR_MESSAGE_CONSTANTS,
  TypeInfoORMServiceError,
} from "../../src/common";

const allowedErrors = new Set<string>([
  ...Object.values(PRIMITIVE_ERROR_MESSAGE_CONSTANTS),
  ...Object.values(ERROR_MESSAGE_CONSTANTS),
  ...Object.values(TypeInfoORMServiceError),
  ...Object.values(IndexQueryErrorCode),
]);

/**
 * Filters errors to determine whether they are safe to return to clients.
 */
export const allowClientError = (error: unknown): boolean => {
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
