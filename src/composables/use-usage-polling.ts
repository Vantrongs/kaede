import { useEventListener, useIntervalFn } from "@vueuse/core";
import { onMounted, type ShallowRef, shallowRef } from "vue";

import Errors from "@/lib/errors";
import { log } from "@/lib/logging/log.ts";

const pendingReads = new WeakMap<() => Promise<unknown>, Promise<unknown>>;

function readUsage<T>(read: () => Promise<T>): Promise<T> {
  const pending = pendingReads.get(read);

  if (pending) {
    return pending as Promise<T>;
  }
  const request = read();
  const clear = (): boolean => pendingReads.delete(read);

  pendingReads.set(read, request);
  void request.then(clear, clear);

  return request;
}

export function useUsagePolling<T>(read: () => Promise<T>, initial: T): ShallowRef<T> {
  const reading = shallowRef<T>(initial);
  let generation = 0;
  let inFlight = false;
  const { isActive, resume, pause } = useIntervalFn(poll, 1000, {
    "immediate": false, "immediateCallback": true,
  });

  async function poll(): Promise<void> {
    if (inFlight) {
      return;
    }
    const started = generation;

    inFlight = true;
    try {
      const value = await readUsage(read);

      if (isActive.value && started === generation) {
        reading.value = value;
      }
    } catch (error) {
      log.error(__PRE_BUNDLED_FILENAME__, "Failed to poll system usage:", Errors.prettify(error));
    } finally {
      inFlight = false;
      if (isActive.value && started !== generation) {
        void poll();
      }
    }
  }

  function syncVisibility(): void {
    if (document.hidden) {
      generation++;
      pause();
    } else {
      resume();
    }
  }

  useEventListener(document, "visibilitychange", syncVisibility);
  onMounted(syncVisibility);

  return reading;
}
