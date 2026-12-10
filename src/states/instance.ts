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

import { type Reactive, reactive, shallowReactive } from "vue";

import { GlobalInternals } from "@/extendable/global-internals.ts";
import { log } from "@/lib/logging/log.ts";
import type { InstanceStatesType } from "@/types/application/instance-states.type.ts";
import type { MinecraftProcessType } from "@/types/launcher/launch/launch-response.type.ts";

type ActiveCheckpoint = {
  "token"       : string;
  "savedAt"     : number;
  "carriedMs"   : number;
  "basePlayTime": number;
  "lastLaunch"  : number;
};
type FinishedCheckpoint = { "token": string; "playTime": number; "lastLaunch": number };
type Checkpoints = { "active": ActiveCheckpoint; "finished": FinishedCheckpoint };
type RestoredRun = { "id": string; "checkpoint": ActiveCheckpoint; "startedAt": number };

export const ActiveRuns = shallowReactive(new Map<string, {
  "process"  : MinecraftProcessType;
  "startedAt": number;
}>);
const pending = new Map<string, FinishedCheckpoint>;
const restored = new Map<string, RestoredRun>;

function storage<T>(action: (store: Storage) => T): T | undefined {
  try {
    return action(localStorage);
  } catch (error) {
    log.warn(__PRE_BUNDLED_FILENAME__, "Playtime checkpoint unavailable:", String(error));
  }
}

function prefix(kind: "active" | "finished"): string {
  return `kaede.playtime:${encodeURIComponent(GlobalInternals.baseDirectory)}:${kind}.`;
}

export let instanceStates: Reactive<InstanceStatesType>;

export function declareInstanceStates(): () => void {
  const previous = instanceStates;

  instanceStates = reactive(structuredClone(GlobalInternals.initialInstances));

  return () => {
    instanceStates = previous;
  };
}

function applyFinished(id: string, checkpoint: FinishedCheckpoint): void {
  const instance = instanceStates[id];

  if (instance && instance.playTime <= checkpoint.playTime) {
    instance.playTime = checkpoint.playTime;
    instance.lastLaunch = checkpoint.lastLaunch;
  }
  pending.set(id, checkpoint);
}

function readCheckpoint<Kind extends keyof Checkpoints>(
  store: Storage, key: string, kind: Kind,
): Checkpoints[Kind] | undefined {
  const value = store.getItem(key);

  if (value === null) {
    return;
  }
  try {
    const checkpoint = JSON.parse(value);
    const fields = kind === "active"
      ? ["lastLaunch", "savedAt", "carriedMs", "basePlayTime"]
      : ["lastLaunch", "playTime"];

    if (typeof checkpoint?.token !== "string" ||
      !fields.every(field => Number.isFinite(checkpoint[field]))) {
      throw new TypeError("Invalid checkpoint fields");
    }

    return checkpoint;
  } catch (error) {
    log.warn(__PRE_BUNDLED_FILENAME__, `Discarding invalid checkpoint ${key}:`, String(error));
    store.removeItem(key);
  }
}

export function restorePlaytime(): boolean {
  restored.clear();
  const activePrefix = prefix("active");
  const finishedPrefix = prefix("finished");

  // Removing a corrupt entry can reorder the remaining Storage keys.
  const keys: Array<string> = [];

  storage(store => {
    for (let index = 0; index < store.length; index++) {
      const key = store.key(index);

      if (key?.startsWith(activePrefix) || key?.startsWith(finishedPrefix)) {
        keys.push(key);
      }
    }
  });
  for (const key of keys) {
    if (key.startsWith(activePrefix)) {
      const checkpoint = storage(store => readCheckpoint(store, key, "active"));

      if (checkpoint) {
        const elapsed = checkpoint.carriedMs + Math.max(0, Date.now() - checkpoint.savedAt);

        restored.set(checkpoint.token, {
          "id"       : key.slice(activePrefix.length),
          checkpoint,
          "startedAt": performance.now() - elapsed,
        });
      }
    } else {
      const checkpoint = storage(store => readCheckpoint(store, key, "finished"));

      if (checkpoint) {
        applyFinished(key.slice(finishedPrefix.length), checkpoint);
      }
    }
  }
  for (const checkpoint of pending.values()) {
    restored.delete(checkpoint.token);
  }

  return pending.size > 0;
}

function saveActive(id: string): void {
  const run = ActiveRuns.get(id);
  const instance = instanceStates[id];

  if (!run || !instance) {
    return;
  }
  const checkpoint: ActiveCheckpoint = {
    "token"       : run.process.token,
    "savedAt"     : Date.now(),
    "carriedMs"   : Math.max(0, performance.now() - run.startedAt),
    "basePlayTime": instance.playTime,
    "lastLaunch"  : instance.lastLaunch,
  };

  storage(store => store.setItem(prefix("active") + id, JSON.stringify(checkpoint)));
}

export function checkpointActivePlaytime(): void {
  for (const id of ActiveRuns.keys()) {
    saveActive(id);
  }
}

export function startPlaytime(
  id: string,
  process: MinecraftProcessType,
  rehydrated = false,
  startedAt = performance.now(),
): void {
  const previous = rehydrated ? restored.get(process.token) : undefined;

  restored.delete(process.token);
  const instance = instanceStates[id];

  if (instance && previous) {
    instance.playTime = Math.max(instance.playTime, previous.checkpoint.basePlayTime);
    instance.lastLaunch = previous.checkpoint.lastLaunch;
  } else if (instance && !rehydrated) {
    instance.lastLaunch = Date.now() - Math.max(0, Math.floor(performance.now() - startedAt));
  }
  ActiveRuns.set(id, { process, "startedAt": previous?.startedAt ?? startedAt });
  saveActive(id);
}

function finish(id: string, checkpoint: FinishedCheckpoint): void {
  applyFinished(id, checkpoint);
  storage(store => store.setItem(prefix("finished") + id, JSON.stringify(checkpoint)));
}

export function missingRunHandlers(): Map<string, (endedAt?: number) => void> {
  const handlers = new Map<string, (endedAt?: number) => void>;

  for (const [token, { id, checkpoint, startedAt }] of restored) {
    handlers.set(token, endedAt => {
      if (!restored.delete(token)) {
        return;
      }
      const elapsed = endedAt === undefined ? checkpoint.carriedMs : endedAt - startedAt;

      finish(id, {
        token,
        "playTime"  : checkpoint.basePlayTime + Math.max(0, Math.floor(elapsed)),
        "lastLaunch": checkpoint.lastLaunch,
      });
    });
  }

  return handlers;
}

export function commitPlaytime(id: string, token: string, endedAt: number): void {
  const run = ActiveRuns.get(id);

  if (run?.process.token !== token) {
    return;
  }
  ActiveRuns.delete(id);
  const instance = instanceStates[id];

  finish(id, {
    token,
    "playTime"  : (instance?.playTime ?? 0) + Math.max(0, Math.floor(endedAt - run.startedAt)),
    "lastLaunch": instance?.lastLaunch ?? 0,
  });
}

export async function flushPlaytime(write: () => Promise<void>): Promise<void> {
  if (pending.size === 0) {
    return write();
  }
  const checkpoints = new Map(pending);

  await write();
  for (const [id, saved] of checkpoints) {
    if (pending.get(id) !== saved) {
      continue;
    }
    const cleaned = storage(store => {
      for (const kind of ["active", "finished"] as const) {
        const key = prefix(kind) + id;

        if (readCheckpoint(store, key, kind)?.token === saved.token) {
          store.removeItem(key);
        }
      }

      return true;
    });

    if (cleaned) {
      pending.delete(id);
    }
  }
}
