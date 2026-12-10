import { expect, mock, spyOn, test } from "bun:test";

import { LaunchStatus } from "@/constants/launcher.ts";
import { GlobalInternals } from "@/extendable/global-internals.ts";
import { getHooks } from "@/extendable/hooks-registry.ts";
import { spawnMinecraft } from "@/lib/launcher/scopes/spawn-minecraft.ts";
import Processes from "@/lib/processes";
import { spawnProcess } from "@/lib/processes/spawn-process.ts";
import { activeRun, cancelLaunch } from "@/states/instance-operation.ts";
import type {
  LaunchResponseType, MinecraftProcessType,
} from "@/types/launcher/launch/launch-response.type.ts";

import {
  exit, id, nativeKill, noop, prepareAndSpawn, useInstanceContextHarness,
} from "./instance-context-harness.ts";

useInstanceContextHarness();

test.each(["spawn", "after hook", "cancel after adoption"])(
  "Stop during %s waits for the native exit", async timing => {
    const { launchInstance, closeInstance, launches } = GlobalInternals.instanceContext!;
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();

    using wrapper = spyOn(Processes, "spawnProcess").mockImplementation((request, handlers) => {
      if (timing === "spawn") cancelLaunch(launches[id]);

      return spawnProcess(request, handlers);
    });
    getHooks().onMinecraftLaunch.after.push(async () => {
      entered.resolve();
      await release.promise;
    });
    const kills = nativeKill.mock.calls.length;
    const launch = launchInstance(id);
    let closing: Promise<void> | undefined;

    if (timing !== "spawn") {
      await entered.promise;
      if (timing === "after hook") closing = closeInstance(id);
      else cancelLaunch(launches[id]);
      release.resolve();
    }
    await Bun.sleep(0);
    const run = activeRun(id)!;

    try {
      expect(launches[id].launching).toBe(1);
      expect(run.kind).toBe("stopping");
      expect(nativeKill).toHaveBeenCalledTimes(kills + 1);
      expect(nativeKill).toHaveBeenLastCalledWith(run.process.pid);
      expect(wrapper).toHaveBeenCalledTimes(1);
    } finally {
      exit(run.process.token);
      await Promise.all([closing, launch]);
    }
    const results = prepareAndSpawn.mock.results;

    expect(await results[results.length - 1].value).toStrictEqual({
      "success": false, "process": undefined,
    });
    expect(launches[id].current).toBe(LaunchStatus.General.Aborted);
    expect(launches[id].launching).toBe(0);
    expect(activeRun(id)).toBeUndefined();
  },
);

test("a confirmed Stop during native spawn closes the child as soon as it is known", async () => {
  const { launchInstance, launches } = GlobalInternals.instanceContext!;
  const afterLaunch = mock(async () => {});

  getHooks().onMinecraftLaunch.after.push(afterLaunch);
  const ready = Promise.withResolvers<number>();
  const release = Promise.withResolvers<void>();

  using wrapper = spyOn(Processes, "spawnProcess").mockImplementation(async (request, handlers) => {
    const helper = await spawnProcess(structuredClone(request), { "onExit": noop });

    cancelLaunch(launches[id]);
    const child = await spawnProcess(structuredClone(request), {
      ...handlers,
      "onExit" : payload => handlers?.onExit?.(payload),
      "onError": payload => handlers?.onError?.(payload),
    });

    ready.resolve(child.pid);
    await release.promise;
    exit(helper.token);

    return child;
  });
  const launch = launchInstance(id);

  const expectedPid = await ready.promise;

  try {
    await Bun.sleep(0);
    const child = activeRun(id)!;

    expect(wrapper).toHaveBeenCalledTimes(1);
    expect(child.process.pid).toBe(expectedPid);
    expect(child.kind).toBe("stopping");
    expect(nativeKill).toHaveBeenLastCalledWith(child.process.pid);
    expect(afterLaunch).not.toHaveBeenCalled();
    exit(child.process.token);
  } finally {
    release.resolve();
    await launch;
  }
  expect(activeRun(id)).toBeUndefined();
});

test("Stop during an owned after hook targets the selected process while a nested spawn is live",
  async () => {
    const { launchInstance, closeInstance } = GlobalInternals.instanceContext!;
    const after = getHooks().onMinecraftLaunch.after;
    const ready = Promise.withResolvers<MinecraftProcessType>();
    const release = Promise.withResolvers<void>();
    let nested: LaunchResponseType | undefined;

    after.push(async options => {
      after.pop();
      after.push(async ({ process }) => {
        ready.resolve(process);
        await release.promise;
      });
      nested = await spawnMinecraft({ ...options, "onClose": noop, "onInput": noop });
    });
    const launch = launchInstance(id);
    const child = await ready.promise;
    const selected = activeRun(id)!.process;
    const kills = nativeKill.mock.calls.length;
    const closing = closeInstance(id);

    try {
      await Bun.sleep(0);
      expect(nativeKill).toHaveBeenLastCalledWith(selected.pid);
      exit(selected.token);
      await closing;
      release.resolve();
      await launch;
      expect(nested).toStrictEqual({ "success": true, "process": child });
      expect(nativeKill).toHaveBeenCalledTimes(kills + 1);
    } finally {
      exit(child.token);
      exit(selected.token);
      release.resolve();
      await Promise.all([closing, launch]);
    }
  },
);
