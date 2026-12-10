export function supportsWorkerSandbox(): boolean {
  return typeof Worker === "function" && typeof WeakRef === "function" &&
    typeof FinalizationRegistry === "function" && typeof queueMicrotask === "function" &&
    typeof AbortController === "function";
}
