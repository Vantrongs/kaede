import { invoke, type InvokeArgs } from "@tauri-apps/api/core";

import { log } from "@/lib/logging/log.ts";

import { throwIfAborted } from "./abort.ts";

const initialRetryDelayMs = 16;
const maxRetryDelayMs = 1000;

export async function invokeCancellable<T>(
  command: string, payload: InvokeArgs, cancelId: string, signal: AbortSignal,
  onCancelError: (error: unknown) => void = () => {
    log.warn(__PRE_BUNDLED_FILENAME__, "HTTP cancellation could not reach the backend");
  },
): Promise<T> {
  throwIfAborted(signal);
  let settled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let retryDelay = initialRetryDelayMs;
  const cancel = (): void => {
    void invoke<boolean>("cancel_downloads", { cancelId }).then(acknowledged => {
      // Separate IPC requests may arrive in reverse order.
      if (acknowledged === false && !settled) {
        timer = setTimeout(cancel, retryDelay);
        retryDelay = Math.min(maxRetryDelayMs, retryDelay * 2);
      }
    }, error => {
      if (!settled) onCancelError(error);
    });
  };

  signal.addEventListener("abort", cancel, { "once": true });
  try {
    return await invoke<T>(command, payload);
  } finally {
    settled = true;
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
    throwIfAborted(signal);
  }
}
