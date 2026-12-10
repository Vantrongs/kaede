import type { NativeErrorType } from "@/types/errors/error-handling.type.ts";

export function extract(error: unknown): NativeErrorType {
  const safeError = {
    "name"   : "Unknown Error",
    "message": "unknown",
    "stack"  : "Unknown Error: unknown",
  };

  // Some errors are string typed
  if (typeof error === "string") {
    safeError.stack = error;

    return safeError;
  }

  if (typeof error !== "object" || error === null) {
    return safeError;
  }

  for (const key of ["name", "message", "stack"] as const) {
    try {
      const value: unknown = Reflect.get(error, key);

      if (typeof value === "string") {
        safeError[key] = value;
      }
    } catch {
      // Keep the default for an unreadable field and collect the remaining fields.
    }
  }

  return safeError;
}