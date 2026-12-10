import { computed, reactive, shallowReactive } from "vue";

import { LaunchStatus } from "@/constants/launcher.ts";
import { createDownloadMap } from "@/lib/network/download-map.ts";
import type { MinecraftProcessType } from "@/types/launcher/launch/launch-response.type.ts";
import type { LauncherStatusesType } from "@/types/launcher/launch/launch-status.type.ts";

type Install = {
  "kind"      : "installing";
  "instanceId": string;
  "cancel"?   : () => Promise<void>;
  "statuses"  : LauncherStatusesType;
};
type Run = {
  "process"        : MinecraftProcessType;
  "statuses"       : LauncherStatusesType;
  "startedAt"      : number;
  "launchPending"  : boolean;
  "excludeSibling"?: (token: string) => void;
  "exit"?          : ReturnType<typeof completion>;
} & ({ "kind": "running" } | { "kind": "stopping"; "closed": Promise<boolean> });
type SpawnObserver = (process: MinecraftProcessType, startedAt?: number) => void;
type Launch = {
  "kind"     : "launching";
  "statuses" : LauncherStatusesType;
  "exited"   : boolean;
  "observe"? : SpawnObserver;
  "stopping"?: Promise<boolean>;
};

type Operation = Install | Run | Launch;
const operations = shallowReactive(new Map<string, Operation>);

export function takeLaunchObserver(
  instanceId: string, statuses: LauncherStatusesType,
): SpawnObserver | undefined {
  const op = operations.get(instanceId);

  if (op?.kind !== "launching" || op.statuses !== statuses) return;
  const observer = op.observe;

  delete op.observe;

  return observer;
}

const cancelled = new WeakSet<LauncherStatusesType>;

export function cancelLaunch(statuses: LauncherStatusesType): void {
  cancelled.add(statuses);
}

export function launchCancelled(statuses: LauncherStatusesType): boolean {
  return cancelled.has(statuses);
}

export function consumeLaunchCancel(statuses: LauncherStatusesType): boolean {
  return cancelled.delete(statuses);
}

export function launchStop(
  id: string, statuses: LauncherStatusesType, child: MinecraftProcessType,
): Promise<boolean> | undefined {
  const op = operations.get(id);

  if (op?.statuses !== statuses) return;
  if (op.kind === "stopping" && op.process === child) return op.closed;
  if (op.kind === "launching" && op.exited) return op.stopping;
}

export const Launches = reactive<Record<string, LauncherStatusesType>>({});
const idle = { "kind": "idle" } as const;

export function operation(id: string): Operation | typeof idle {
  return operations.get(id) ?? idle;
}

export function activeRun(id: string): Run | undefined {
  const op = operations.get(id);

  return op?.kind === "running" || op?.kind === "stopping" ? op : undefined;
}

export function operationIds(): IterableIterator<string> {
  return operations.keys();
}

function status(instanceId: string): LauncherStatusesType {
  return {
    instanceId, "launching": 1, "current"  : LaunchStatus.General.Starting,
    "downloads": { "current": createDownloadMap(), "success": 0, "failed": 0, "total": 0 },
  };
}

export function beginLaunch(id: string, observe?: SpawnObserver): LauncherStatusesType | undefined {
  if (operations.has(id)) return;
  const statuses = reactive(status(id));

  operations.set(id, { "kind": "launching", statuses, observe, "exited": false });
  Launches[id] = statuses;

  return statuses;
}

export async function finishLaunch(id: string, statuses: LauncherStatusesType): Promise<void> {
  try {
    let op = operations.get(id);

    while (op?.kind === "stopping" && op.statuses === statuses) {
      await op.closed;
      op = operations.get(id);
    }
    if (!op || op.kind === "installing" || op.statuses !== statuses) return;
    if (op.kind === "launching") {
      const stopped = op.stopping ? await op.stopping : false;

      if (operations.get(id) !== op) return;
      if (launchCancelled(statuses) || stopped ||
        (op.exited && statuses.current !== LaunchStatus.Errors.UnhandledError)) {
        statuses.current = LaunchStatus.General.Aborted;
      }
      statuses.launching = 0;
      operations.delete(id);
    } else {
      op.launchPending = false;
      statuses.launching = 2;
      if (statuses.current !== LaunchStatus.Errors.UnhandledError) {
        statuses.current = LaunchStatus.General.Success;
      }
    }
  } finally {
    cancelled.delete(statuses);
  }
}

function findInstall(): Install | undefined {
  for (const op of operations.values()) {
    if (op.kind === "installing") return op;
  }
}

export const ActiveInstall = computed(findInstall);

export function beginInstall(id: string, progress = status(id)): Install {
  if (operations.has(id) || ActiveInstall.value) throw new Error("Another operation is active");
  const install = shallowReactive<Install>({
    "kind": "installing", "instanceId": id, "statuses": reactive(progress),
  });

  install.statuses.current = undefined;
  operations.set(id, install);
  Launches[id] = install.statuses;

  return install;
}

export function finishInstall(install: Install): void {
  if (operations.get(install.instanceId) === install) {
    delete Launches[install.instanceId];
    operations.delete(install.instanceId);
  }
}

function completion(): { "promise": Promise<void>; "resolve": () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>(done => {
    resolve = done;
  });

  return { promise, resolve };
}

export function recordRun(
  id: string, process: MinecraftProcessType, startedAt: number, rehydrated: boolean,
  managed = rehydrated, excludeSibling?: (token: string) => void,
): boolean {
  const op = operations.get(id);

  if (op && (op.kind !== "launching" || op.exited || rehydrated)) return false;
  const statuses = op?.statuses ?? reactive(status(id));

  operations.set(id, {
    "kind"         : "running", process, startedAt, statuses, excludeSibling, "launchPending": !!op,
    "exit"         : managed ? completion() : undefined,
  });
  if (!op) {
    statuses.launching = 2;
    statuses.current = LaunchStatus.General.Success;
  }
  Launches[id] = statuses;

  return true;
}

export function stopRun(id: string, stop: (run: Run) => Promise<boolean>): Promise<boolean> {
  const run = activeRun(id);

  if (!run) return Promise.resolve(false);
  if (run.kind === "stopping") return run.closed;
  const closed = Promise.resolve().then(() => stop(stopping))
    .finally(() => {
      if (operations.get(id) === stopping) operations.set(id, run);
    });
  const stopping: Run = { ...run, "kind": "stopping", closed };

  operations.set(id, stopping);

  return closed;
}

export function finishRun(id: string, token: string): void {
  const run = activeRun(id);

  if (run?.process.token === token) {
    run.exit?.resolve();
    run.statuses.current = LaunchStatus.General.Aborted;
    if (run.launchPending) {
      operations.set(id, {
        "kind"    : "launching", "statuses": run.statuses, "exited"  : true,
        "stopping": run.kind === "stopping" ? run.closed : undefined,
      });
    } else {
      run.statuses.launching = 0;
      operations.delete(id);
    }
  }
}
