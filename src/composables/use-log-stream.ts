/*
 * Kaede, a Minecraft Launcher
 * Copyright (C) 2026  windstone <notwindstone@gmail.com> and contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

import { Channel } from "@tauri-apps/api/core";
import { onMounted, type ShallowRef, shallowRef, watch, watchEffect } from "vue";

import { BrowserLogBuffer } from "@/extendable/global-internals.ts";
import Browser from "@/lib/browser";
import Errors from "@/lib/errors";
import Logging from "@/lib/logging";
import { log } from "@/lib/logging/log.ts";

type LogStreamEventType =
  | { "type": "snapshot"; "data": Array<string> }
  | { "type": "lines";    "data": Array<string> }
  | { "type": "truncated" };

let activeId: number | undefined;
let stopRunning: (() => void) | undefined;
let readyToStart: Promise<void> = Promise.resolve();

function subscriptionId(): number {
  const [high, low] = crypto.getRandomValues(new Uint32Array(2));

  return ((high % (2 ** 21)) * (2 ** 32)) + low || 1;
}

export type LogBuffer = { "list": Array<string>; "dropped"?: number; "revision"?: number };

export function useLogStream(active: () => boolean = () => true): {
  "lines": ShallowRef<LogBuffer>;
} {
  const isBrowser = Browser.detectIsBrowser();
  const lines = shallowRef<LogBuffer>({ "list": [] });

  if (isBrowser) {
    watchEffect(() => {
      if (active()) {
        lines.value = { ...BrowserLogBuffer.value };
      }
    });

    return { lines };
  }

  async function start(id: number): Promise<void> {
    let registered = false;
    let stopping: Promise<boolean> | undefined;

    async function sendStop(retryOnError = true): Promise<boolean> {
      try {
        await Logging.stopStreamingLogs(id);

        return true;
      } catch (error: unknown) {
        log.error(
          __PRE_BUNDLED_FILENAME__, "Stopping the log stream failed:", Errors.prettify(error),
        );

        // Unmount may be the last request to stop this tail.
        return retryOnError && stopRunning === stop && sendStop(false);
      }
    }

    function stop(registeredLate = false): void {
      stopping = stopping
        ? stopping.then(stopped => (stopped && !registeredLate) || sendStop())
        : sendStop();
      readyToStart = stopping.then(stopped => {
        if (!stopped) {
          // A replacement must reach LogTail::begin to cancel a tail whose stop failed.
          release();
        }

        return released;
      });
    }

    function receive(event: LogStreamEventType): void {
      if (id !== activeId) {
        // A stop sent before Rust registered the tail can miss it.
        if (!registered && stopRunning === stop) {
          registered = true;
          stop(true);
        }

        return;
      }

      registered = true;

      switch (event.type) {
        case "snapshot": {
          lines.value = { "list": event.data };

          break;
        }
        case "lines": {
          for (const line of event.data) {
            lines.value.list.push(line);
          }

          lines.value = { "list": lines.value.list };

          break;
        }
        case "truncated": {
          lines.value = { "list": [] };

          break;
        }
      }
    }

    // A late snapshot can queue another stop while this activation waits.
    let pending: Promise<void>;

    do {
      pending = readyToStart;
      await pending;
    } while (pending !== readyToStart);

    if (id !== activeId || !active()) {
      return;
    }

    let release!: () => void;
    const released = new Promise<void>(resolve => {
      release = resolve;
    });

    stopRunning = stop;
    try {
      await Logging.streamLogs(new Channel(receive), id);
    } finally {
      release();
      if (stopRunning === stop) {
        stopRunning = undefined;
      }
    }
  }

  onMounted(() => {
    watch(active, (enabled, _, onCleanup) => {
      if (!enabled) {
        return;
      }

      const id = subscriptionId();

      activeId = id;
      stopRunning?.();
      onCleanup(() => {
        if (activeId === id) {
          activeId = undefined;
          stopRunning?.();
        }
      });

      void start(id).catch((error: unknown) => {
        log.error(__PRE_BUNDLED_FILENAME__, "The log stream failed:", Errors.prettify(error));
      });
    }, { "immediate": true });
  });

  return { lines };
}
