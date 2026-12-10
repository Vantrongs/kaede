import { expect } from "bun:test";
import { toRaw, watch } from "vue";

import { GlobalInternals } from "@/extendable/global-internals.ts";
import {
  dispatchProcessExit, ProcessHandlers, rehydrateProcesses, toProcessHandle,
} from "@/lib/processes/core.ts";
import { SpawnObservers, spawnProcess } from "@/lib/processes/spawn-process.ts";
import {
  ActiveRuns, checkpointActivePlaytime, commitPlaytime, declareInstanceStates, flushPlaytime,
  instanceStates, missingRunHandlers, restorePlaytime, startPlaytime,
} from "@/states/instance.ts";
import { dto, id, instanceTest, process, token } from "@/states/instance-test-fixture.ts";
import type { ProcessHandleType } from "@/types/application/server-process.type.ts";
import type { MinecraftProcessType } from "@/types/launcher/launch/launch-response.type.ts";

for (const [outcome, reloadWall, expected] of [
  ["live", 4000, 1225],
  ["absent", 6000 + (2 * 86_400_000), 1025],
  ["exits during setup", 6500, 1625],
  ["exits during list", 6500, 1725],
  ["buffer overflow", 6500, 1725],
] as const) {
  instanceTest(`Recover playtime: ${outcome}`, async ({ clock, reload, ipc, saved }) => {
    startPlaytime(id, process);
    clock(1100, 6000);
    checkpointActivePlaytime();
    clock(5, reloadWall);
    reload();
    let calls = 0;
    let listening = false;

    ipc(() => {
      expect(listening).toBe(true);
      calls++;
      if (outcome === "buffer overflow" && calls === 1) {
        for (let index = 0; index < 300; index++) {
          dispatchProcessExit({ "token": String(index), "pid": 2, "code": 0, "signal": null });
        }
      }
      clock(calls === 1 ? 205 : 305, reloadWall);
      if (calls === 1 && (outcome === "exits during list" || outcome === "buffer overflow")) {
        dispatchProcessExit({ token, "pid": dto.pid, "code": 0, "signal": null });
      }

      return outcome === "absent" || outcome === "exits during setup" || calls > 1 ? [] : [dto];
    });
    const attach = (handle: ProcessHandleType): void => {
      startPlaytime(id, handle as MinecraftProcessType, true);
    };

    const ready = Promise.resolve().then(() => {
      listening = true;
      if (outcome === "exits during setup") {
        clock(105, reloadWall);
        dispatchProcessExit({ token, "pid": dto.pid, "code": 0, "signal": null });
      }
    });

    await rehydrateProcesses(handle => {
      attach(handle);

      return {};
    }, (handle, { endedAt }) => {
      attach(handle);
      commitPlaytime(id, token, endedAt);
    }, missingRunHandlers(), ready);
    if (outcome === "live") {
      expect(ActiveRuns.has(id)).toBe(true);
      commitPlaytime(id, token, performance.now());
    }
    commitPlaytime(id, token, performance.now());
    let persisted = 0;

    await flushPlaytime(async () => {
      persisted = instanceStates[id].playTime;
    });
    expect(persisted).toBe(expected);
    expect(ActiveRuns.has(id)).toBe(false);
    expect(saved.size).toBe(0);
  });
}

function recoverMissingRuns(): Promise<Array<ProcessHandleType>> {
  return rehydrateProcesses(() => ({}), undefined, missingRunHandlers());
}

instanceTest("Keep observed exits across list retries", async ({ clock, reload, ipc }) => {
  startPlaytime(id, process);
  clock(1100, 6000);
  checkpointActivePlaytime();
  clock(5, 6500);
  reload();
  ipc(() => {
    clock(205, 6700);
    dispatchProcessExit({ token, "pid": dto.pid, "code": 0, "signal": null });
    throw new Error("list failed");
  });

  await expect(recoverMissingRuns()).rejects.toThrow("list failed");
  clock(305, 6800);
  ipc(() => []);
  await recoverMissingRuns();
  expect(instanceStates[id].playTime).toBe(1725);
});

instanceTest("Restore valid checkpoints alongside corrupt ones", async ({ clock, saved, ipc }) => {
  const prefix = `kaede.playtime:${encodeURIComponent(GlobalInternals.baseDirectory)}:`;

  saved.set(prefix + "active.invalid-json", "");
  saved.set(prefix + "finished.invalid-json", "{");
  saved.set(prefix + "active.invalid-fields", JSON.stringify({ token, "lastLaunch": 0 }));
  saved.set(prefix + "finished.invalid-fields", JSON.stringify({ token, "lastLaunch": 0 }));
  startPlaytime(id, process);
  clock(1100, 6000);
  checkpointActivePlaytime();
  ActiveRuns.clear();
  expect(restorePlaytime()).toBe(false);
  expect([...saved.keys()]).toEqual([prefix + "active." + id]);
  expect(missingRunHandlers().has(token)).toBe(true);
  ipc(() => []);
  await recoverMissingRuns();
  expect(instanceStates[id].playTime).toBe(1025);
});

instanceTest("Flush clears corrupt checkpoints after persisting playtime", async ({ saved }) => {
  startPlaytime(id, process);
  commitPlaytime(id, token, performance.now());
  for (const key of saved.keys()) {
    saved.set(key, "{");
  }
  await flushPlaytime(async () => {});
  expect(saved.size).toBe(0);
  expect(restorePlaytime()).toBe(false);
});

function observe(handle: ProcessHandleType, startedAt: number): void {
  startPlaytime(id, handle as MinecraftProcessType, false, startedAt);
}

instanceTest("Credit an exit before the spawn reply", async ({ clock, ipc }) => {
  SpawnObservers.add(observe);
  try {
    ipc((_cmd, { spec }) => {
      clock(175, 5075);
      dispatchProcessExit({ "token": spec.token, "pid": 7, "code": 0, "signal": null });
      expect(instanceStates[id].playTime).toBe(100);
      clock(300, 5200);

      return { ...spec, "pid": 7 };
    });
    const handle = await spawnProcess({
      "program": { "type": "path", "value": "java" }, "kind": "minecraft", "meta": dto.meta,
    }, {
      "onExit": () => commitPlaytime(id, ActiveRuns.get(id)!.process.token, performance.now()),
    });

    expect(ProcessHandlers.has(handle.token)).toBe(false);
    expect(ActiveRuns.has(id)).toBe(false);
    expect(instanceStates[id].playTime).toBe(100);
  } finally {
    SpawnObservers.delete(observe);
  }
});

for (const stage of ["spawn", "exit"] as const) {
  instanceTest(`Quota failure at ${stage}`, async ({ clock, quota, saved }) => {
    quota(stage === "spawn");
    startPlaytime(id, process);
    expect(ActiveRuns.has(id)).toBe(true);
    quota(false);
    checkpointActivePlaytime();
    clock(200, 9999);
    quota(stage === "exit");
    commitPlaytime(id, token, performance.now());
    expect(instanceStates[id].playTime).toBe(125);
    expect(ActiveRuns.has(id)).toBe(false);
    await expect(flushPlaytime(async () => {
      throw new Error("write failed");
    })).rejects.toThrow("write failed");
    quota(false);
    await flushPlaytime(async () => {});
    expect(instanceStates[id].playTime).toBe(125);
    expect(saved.size).toBe(0);
  });
}

instanceTest("Preserve a replacement process during replay", async ({ clock, saved }) => {
  startPlaytime(id, process);
  clock(1100, 6000);
  commitPlaytime(id, token, performance.now());
  await expect(flushPlaytime(async () => {
    throw new Error("write failed");
  })).rejects.toThrow("write failed");
  declareInstanceStates();
  expect(instanceStates[id].playTime).toBe(25);
  restorePlaytime();
  restorePlaytime();
  expect(instanceStates[id].playTime).toBe(1025);
  const previousFlush = flushPlaytime(async () => {});
  const next = { ...process, "token": "replacement" };

  startPlaytime(id, next);
  commitPlaytime(id, token, performance.now());
  await previousFlush;
  expect(saved.size).toBe(1);
  expect(ActiveRuns.get(id)?.process.token).toBe(next.token);
  commitPlaytime(id, next.token, performance.now());
  await flushPlaytime(async () => {});
  expect(saved.size).toBe(0);
});

instanceTest("Coexisting runs accrue only their own elapsed time", async ({ clock, reload }) => {
  const second = "second-instance";

  instanceStates[second] = structuredClone(toRaw(instanceStates[id]));
  const other = toProcessHandle({
    ...dto, "token": "second-game", "meta": { "instanceId": second },
  });
  let changes = 0;
  const stop = watch(instanceStates, () => {
    changes++;
  }, { "flush": "sync" });

  try {
    startPlaytime(id, process);
    clock(300, 5200);
    startPlaytime(second, other);
    clock(1100, 6000);
    checkpointActivePlaytime();
    expect(changes).toBe(2);
    expect(instanceStates[id].playTime).toBe(25);
    expect(GlobalInternals.initialInstances[id].lastLaunch).toBe(0);
    clock(5, 6200);
    reload();
    startPlaytime(id, process, true);
    startPlaytime(second, other, true);
    expect(instanceStates[id].lastLaunch).toBe(5000);
    expect(instanceStates[second].lastLaunch).toBe(5200);
    clock(205, 7000);
    commitPlaytime(id, process.token, performance.now());
    commitPlaytime(second, other.token, performance.now());
    expect(instanceStates[id].playTime).toBe(1425);
    expect(instanceStates[second].playTime).toBe(1225);
  } finally {
    stop();
  }
});
