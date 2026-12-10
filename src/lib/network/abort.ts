export function abortReason(signal: AbortSignal): unknown {
  // Older WebViews expose the aborted flag without a reason.
  return "reason" in signal ? signal.reason : new DOMException("Request aborted", "AbortError");
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortReason(signal);
}
