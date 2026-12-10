import { isSafeDOMError, type SafeDOMError, type SafeDOMErrorCode } from "ark-of-atrahasis";

const messages = {
  "CROSS_OWNER_NODE"    : "Supply a node created by this domain.",
  "DOM_OPERATION_FAILED": "The owner realm could not complete the DOM operation.",
  "INVALID_ARGUMENT"    : "Check the argument type and permitted values.",
  "NODE_DISPOSED"       : "The node has been disposed.",
  "POLICY_DENIED"       : "The host has disabled this capability.",
  "UNSUPPORTED_EVENT"   : "Choose an event from PUBLIC_EVENT_CATALOG.",
  "URL_DENIED"          : "The URL or CSS resource is denied.",
} satisfies Partial<Record<SafeDOMErrorCode, string>>;

export function failUI(code: keyof typeof messages, operation: string): never {
  throw Object.freeze({ code, "message": messages[code], operation } satisfies SafeDOMError);
}

export function workerErrorMessage(error: unknown): string {
  if (isSafeDOMError(error)) return `${error.code} (${error.operation}): ${error.message}`;
  try {
    return String(error);
  } catch {
    return "Plugin threw an unprintable value";
  }
}
