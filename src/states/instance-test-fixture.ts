import "../../scripts/setup-tests.ts";

import { expect, spyOn, test } from "bun:test";
import { toRaw } from "vue";

import { DefaultInstanceSettings } from "@/constants/launcher.ts";
import { GlobalInternals } from "@/extendable/global-internals.ts";
import { getDefaultConfig } from "@/lib/configs/scopes/get-default-config.ts";
import { ProcessHandlers, toProcessHandle } from "@/lib/processes/core.ts";
import States from "@/states";
import {
  ActiveRuns, declareInstanceStates, flushPlaytime, instanceStates, restorePlaytime,
} from "@/states/instance.ts";

export const id = "test-instance";
export const token = "game";
export const dto = { token, "meta": { "instanceId": id }, "pid": 1, "kind": "minecraft" };
export const process = toProcessHandle(dto);

type Fixture = {
  "clock" : (mono: number, wall: number) => void;
  "quota" : (fail: boolean) => void;
  "reload": () => void;
  "ipc"   : (invoke: (cmd: string, arguments_: { "spec": typeof dto }) => unknown) => void;
  "saved" : Map<string, string>;
};

export function instanceTest(title: string, check: (fixture: Fixture) => Promise<void>): void {
  test(title, () => withInstance(check));
}

async function withInstance(check: (fixture: Fixture) => Promise<void>): Promise<void> {
  const config = await getDefaultConfig();
  const previous = GlobalInternals.initialInstances;
  const singleton = instanceStates;
  const storage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const windowDescriptor = Object.getOwnPropertyDescriptor(globalThis, "window");
  const saved = new Map<string, string>;
  let rejectWrites = false;
  const wall = spyOn(Date, "now").mockReturnValue(5000);
  const mono = spyOn(performance, "now").mockReturnValue(100);

  Object.defineProperty(globalThis, "localStorage", {
    "configurable": true,
    "value"       : {
      get "length"() {
        return saved.size;
      },
      "key"       : (index: number) => [...saved.keys()][index] ?? null,
      "getItem"   : (key: string) => saved.get(key) ?? null,
      "removeItem": (key: string) => saved.delete(key),
      "setItem"   : (key: string, value: string) => {
        if (rejectWrites) {
          throw new Error("quota");
        }
        saved.set(key, value);
      },
    },
  });
  GlobalInternals.initialInstances = { [id]: {
    ...config.minecraft, ...DefaultInstanceSettings,
    "playTime": 25, "patchVersions": { "net.minecraft": "test" },
  } };
  const restore = declareInstanceStates();

  try {
    await check({
      saved,
      "clock": (now, date) => {
        mono.mockReturnValue(now);
        wall.mockReturnValue(date);
      },
      "quota": fail => {
        rejectWrites = fail;
      },
      "ipc": invoke => Object.defineProperty(globalThis, "window", {
        "configurable": true, "value": { "__TAURI_INTERNALS__": { invoke } },
      }),
      "reload": () => {
        GlobalInternals.initialInstances = structuredClone(toRaw(instanceStates));
        ActiveRuns.clear();
        declareInstanceStates();
        restorePlaytime();
      },
    });
  } finally {
    await flushPlaytime(async () => {});
    ActiveRuns.clear();
    ProcessHandlers.delete(token);
    restore();
    GlobalInternals.initialInstances = previous;
    mono.mockRestore();
    wall.mockRestore();
    const globals = [["localStorage", storage], ["window", windowDescriptor]] as const;

    for (const [key, descriptor] of globals) {
      if (descriptor) {
        Object.defineProperty(globalThis, key, descriptor);
      } else {
        Reflect.deleteProperty(globalThis, key);
      }
    }
    expect(States.instanceStates).toBe(singleton);
  }
}
