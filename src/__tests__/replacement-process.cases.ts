import { expect, mock, spyOn, test } from "bun:test";
import { watch } from "vue";

import { LaunchStatus } from "@/constants/launcher.ts";
import { GlobalInternals } from "@/extendable/global-internals.ts";
import { getHooks } from "@/extendable/hooks-registry.ts";
import { spawnMinecraft } from "@/lib/launcher/scopes/spawn-minecraft.ts";
import Processes from "@/lib/processes";
import { rehydrateProcesses, toProcessHandle } from "@/lib/processes/core.ts";
import { spawnProcess } from "@/lib/processes/spawn-process.ts";
import { instanceStates } from "@/states/instance.ts";
import { activeRun, cancelLaunch } from "@/states/instance-operation.ts";
import type { MinecraftProcessType } from "@/types/launcher/launch/launch-response.type.ts";

import {
  exit, id, listProcesses, nativeKill, noop, prepareAndSpawn, useInstanceContextHarness,
} from "./instance-context-harness.ts";
import { launchHooks } from "./launch-extension-fixture.ts";

useInstanceContextHarness();

test.each(["before adoption", "after adoption"])("nested launcher exits %s", async order => {
  const { launchInstance, closeInstance } = GlobalInternals.instanceContext!;
  const { before } = getHooks().onMinecraftLaunch;
  const closed = mock(noop);
  const clock = spyOn(performance, "now").mockReturnValue(100);
  const initial = instanceStates[id].playTime;
  const notification = Promise.withResolvers<void>();
  const credits: Array<number> = [];
  const killed = mock(async () => {
    credits.push(instanceStates[id].playTime);
    notification.resolve();
  });
  const observed: Array<number> = [];
  const stopWatching = watch(
    () => GlobalInternals.instanceContext!.launches[id]?.current,
    status => {
      if (status === LaunchStatus.General.Aborted) observed.push(instanceStates[id].playTime);
    },
    { "flush": "sync" },
  );
  const idleCredits: Array<number> = [];
  const stopWatchingLaunch = watch(
    () => GlobalInternals.instanceContext!.launches[id]?.launching,
    launching => {
      if (launching === 0) idleCredits.push(instanceStates[id].playTime);
    },
    { "flush": "sync" },
  );
  const publicExit = mock(noop);
  let child!: MinecraftProcessType;

  getHooks().onMinecraftKill.after.push(killed);
  before.push(async options => {
    before.pop();
    const result = await spawnMinecraft({ ...options, "onClose": closed, "onInput": noop });

    if (!result.success || !result.process) throw new Error("nested launch failed");
    child = result.process;
    clock.mockReturnValue(500);
    if (order === "before adoption") {
      exit(child.token);
      await notification.promise;
    }

    return { "status": "stop", "response": { "success": true, "process": { ...child } } };
  });
  await launchInstance(id);
  if (order === "after adoption") {
    listProcesses.mockReturnValueOnce([child]);
    await rehydrateProcesses(() => ({ "onExit": publicExit }));
    const closing = closeInstance(id);

    await Bun.sleep(0);
    exit(child.token);
    await closing;
    expect(publicExit).toHaveBeenCalledTimes(1);
  }
  expect(activeRun(id)).toBeUndefined();
  expect(closed).toHaveBeenCalledTimes(1);
  stopWatching();
  stopWatchingLaunch();
  expect(killed).toHaveBeenCalledTimes(1);
  expect(credits).toEqual([order === "before adoption" ? initial : initial + 400]);
  expect(observed).toEqual([initial + 400]);
  expect(idleCredits).toEqual([initial + 400]);
});

test("published forwarding signatures preserve an exit before the wrapper returns", async () => {
  const { launchInstance } = GlobalInternals.instanceContext!;
  const clock = spyOn(performance, "now").mockReturnValue(100);
  const initial = instanceStates[id].playTime;
  const afterLaunch = mock(async () => {});
  const killed = mock(async () => {});

  const notification = Promise.withResolvers<void>();

  getHooks().onMinecraftLaunch.after.push(afterLaunch);
  getHooks().onMinecraftKill.after.push(killed, async () => notification.resolve());
  using wrapper = spyOn(Processes, "spawnProcess").mockImplementation(async (request, handlers) => {
    const child = await spawnProcess(structuredClone(request), {
      ...handlers, "onExit": payload => handlers?.onExit?.(payload),
    });

    handlers?.onOutput?.(["wrapper log"], "stdout");
    clock.mockReturnValue(250);
    exit(child.token);
    await notification.promise;
    clock.mockReturnValue(900);

    return child;
  });
  await launchInstance(id);
  expect(wrapper.mock.calls[0]).toHaveLength(2);
  expect(afterLaunch).not.toHaveBeenCalled();
  expect(killed).toHaveBeenCalledTimes(1);
  expect(instanceStates[id].playTime).toBe(initial + 150);
  expect(activeRun(id)).toBeUndefined();
  expect(GlobalInternals.instanceContext!.logs[id].list).toEqual(["wrapper log"]);
});

test("a nested exit notifies before a decorated spawn wrapper returns", async () => {
  const { launchInstance } = GlobalInternals.instanceContext!;
  const { before } = getHooks().onMinecraftLaunch;
  const notification = Promise.withResolvers<void>();
  const killed = mock(async () => notification.resolve());
  const closed = mock(noop);

  getHooks().onMinecraftKill.after.push(killed);
  before.push(async options => {
    before.pop();
    const response = await spawnMinecraft({ ...options, "onClose": closed, "onInput": noop });

    return { "status": "stop", response };
  });
  using wrapper = spyOn(Processes, "spawnProcess").mockImplementation(async (request, handlers) => {
    const child = await spawnProcess(structuredClone(request), {
      ...handlers, "onExit": payload => handlers?.onExit?.(payload),
    });

    exit(child.token);
    await notification.promise;

    return child;
  });
  await launchInstance(id);
  expect(wrapper).toHaveBeenCalledTimes(1);
  expect(closed).toHaveBeenCalledTimes(1);
  expect(killed).toHaveBeenCalledTimes(1);
  expect(activeRun(id)).toBeUndefined();
});

test.each([false, true])("published launch hook payloads (async %p)", async asynchronous => {
  const { launchInstance, closeInstance } = GlobalInternals.instanceContext!;
  const hooks = getHooks().onMinecraftLaunch;
  const process = toProcessHandle({
    "token": "fixture-" + asynchronous, "pid"  : 10, "kind" : "minecraft",
    "meta" : { "instanceId": id },
  });

  for (const response of ["continue", "veto", process] as const) {
    const received = mock(noop);
    const fixture = launchHooks(response, asynchronous, received);

    hooks.before.splice(0, hooks.before.length, ...fixture.before);
    hooks.after.splice(0, hooks.after.length, ...fixture.after);
    await launchInstance(id);
    expect(received).toHaveBeenCalledWith("java", [], id, id);
    if (response === "continue") {
      const child = activeRun(id)!.process;

      expect(received).toHaveBeenCalledWith("java", [], id, id, child.pid);
      exit(child.token);
    } else if (response === "veto") expect(activeRun(id)).toBeUndefined();
    else {
      expect(activeRun(id)?.process).toBe(process);
      await closeInstance(id);
    }
  }
});

test("distinct unmanaged PIDs sharing a token each settle once", async () => {
  const { closeInstance, launchInstance } = GlobalInternals.instanceContext!;
  const hooks = getHooks().onMinecraftLaunch;
  const clock = spyOn(performance, "now");
  const initial = instanceStates[id].playTime;
  const kill = mock(async () => {});
  const exited: Array<number> = [];

  getHooks().onMinecraftKill.after.push(async pid => {
    exited.push(pid);
  });
  for (const pid of [11, 12]) {
    const process = {
      ...toProcessHandle({
        "token": "shared", pid, "kind": "minecraft", "meta": { "instanceId": id },
      }),
      kill,
    };

    hooks.before.splice(0, hooks.before.length, () => ({
      "status": "stop", "response": { "success": true, process },
    }));
    clock.mockReturnValue(pid * 100);
    await launchInstance(id);
    expect(activeRun(id)?.process).toBe(process);
    clock.mockReturnValue((pid * 100) + 50);
    await closeInstance(id);
    await launchInstance(id);
    expect(activeRun(id)).toBeUndefined();
  }
  expect(kill).toHaveBeenCalledTimes(2);
  expect(exited).toEqual([11, 12]);
  expect(instanceStates[id].playTime).toBe(initial + 100);
});

test.each(["approve", "veto"])("Stop reaches a nested launch before its after hook ends (%s)",
  async decision => {
    const { launchInstance, launches } = GlobalInternals.instanceContext!;
    const hooks = getHooks().onMinecraftLaunch;
    const entered = Promise.withResolvers<MinecraftProcessType>();
    const release = Promise.withResolvers<void>();
    const beforeKill = mock(async () => (decision === "approve"
      ? { "status": "continue" as const } : { "status": "stop" as const, "response": undefined }));
    const kills = nativeKill.mock.calls.length;

    getHooks().onMinecraftKill.before.push(beforeKill);
    hooks.before.push(async options => {
      hooks.before.pop();
      const response = await spawnMinecraft({ ...options, "onClose": noop, "onInput": noop });

      return { "status": "stop", response };
    });
    hooks.after.push(async ({ process }) => {
      entered.resolve(process);
      await release.promise;
    });
    const launch = launchInstance(id);
    const child = await entered.promise;

    try {
      cancelLaunch(launches[id]);
      cancelLaunch(launches[id]);
      await Bun.sleep(0);
      expect(beforeKill).toHaveBeenCalledTimes(1);
      expect(beforeKill).toHaveBeenCalledWith(child);
      expect(nativeKill).toHaveBeenCalledTimes(kills + (decision === "approve" ? 1 : 0));
      release.resolve();
      if (decision === "approve") {
        await Bun.sleep(0);
        const calls = prepareAndSpawn.mock.calls.length;

        await launchInstance(id);
        expect(prepareAndSpawn).toHaveBeenCalledTimes(calls);
        exit(child.token);
      }
      await launch;
      const results = prepareAndSpawn.mock.results;

      expect(await results[results.length - 1].value).toStrictEqual(decision === "approve"
        ? { "success": false, "process": undefined } : { "success": true, "process": child });
      expect(launches[id].current).toBe(decision === "approve"
        ? LaunchStatus.General.Aborted : LaunchStatus.General.Success);
      expect(activeRun(id)?.process).toBe(decision === "approve" ? undefined : child);
      expect(nativeKill).toHaveBeenCalledTimes(kills + (decision === "approve" ? 1 : 0));
    } finally {
      exit(child.token);
      release.resolve();
      await launch;
    }
  },
);
