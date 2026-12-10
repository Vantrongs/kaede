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
  "kind"    : "launching";
  "statuses": LauncherStatusesType;
  "exited"  : boolean;
  "observe"?: SpawnObserver;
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

type StopHandler = { "process": MinecraftProcessType; "stop": () => Promise<boolean> };
type StopDecision = { "process": MinecraftProcessType; "result": Promise<boolean> };
const stopHandlers = shallowReactive(new WeakMap<LauncherStatusesType, StopHandler[]>);
// True records a request made before a child was available to decide it.
const cancellations = new WeakMap<LauncherStatusesType, true | StopDecision>;

export function launchCancellation(
  statuses: LauncherStatusesType, child?: MinecraftProcessType,
): true | Promise<boolean> | undefined {
  const decision = cancellations.get(statuses);

  if (decision === true) return true;
  if (!child || decision?.process === child) return decision?.result;
}

export function cancelLaunch(statuses: LauncherStatusesType): true | Promise<boolean> {
  const pending = cancellations.get(statuses);

  if (pending && pending !== true) return pending.result;
  const handlers = stopHandlers.get(statuses);
  const selected = activeRun(statuses.instanceId)?.process;
  const handler = handlers?.find(candidate => candidate.process === selected) ??
    handlers?.[handlers.length - 1];

  if (!handler) {
    cancellations.set(statuses, true);

    return true;
  }
  const result = Promise.resolve().then(handler.stop)
    .then(stopped => {
      if (!stopped) cancellations.delete(statuses);

      return stopped;
    });

  cancellations.set(statuses, { "process": handler.process, result });

  return result;
}

export function hasLaunchProcess(statuses: LauncherStatusesType): boolean {
  return stopHandlers.has(statuses);
}

export function onLaunchCancel(statuses: LauncherStatusesType, handler: StopHandler): () => void {
  stopHandlers.set(statuses, [...(stopHandlers.get(statuses) ?? []), handler]);
  if (cancellations.get(statuses) === true) cancelLaunch(statuses);

  return () => {
    const remaining = stopHandlers.get(statuses)?.filter(candidate => candidate !== handler);

    if (remaining?.length) stopHandlers.set(statuses, remaining);
    else stopHandlers.delete(statuses);
  };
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
  const decision = launchCancellation(statuses);
  const cancelled = decision === true || (decision && await decision);
  const op = operations.get(id);

  if (!op || op.kind === "installing" || op.statuses !== statuses) return;

  stopHandlers.delete(statuses);
  if (op.kind === "launching") {
    if (cancelled || (op.exited && statuses.current !== LaunchStatus.Errors.UnhandledError)) {
      statuses.current = LaunchStatus.General.Aborted;
    }

    statuses.launching = 0;
    operations.delete(id);
  } else {
    op.launchPending = false;
    if (op.kind === "running") {
      statuses.launching = 2;
      if (statuses.current !== LaunchStatus.Errors.UnhandledError) {
        statuses.current = LaunchStatus.General.Success;
      }
    }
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
      if (operations.get(id) === stopping) {
        if (!stopping.launchPending) run.statuses.launching = 2;
        operations.set(id, { ...run, "launchPending": stopping.launchPending });
      }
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
      operations.set(id, { "kind": "launching", "statuses": run.statuses, "exited": true });
    } else {
      run.statuses.launching = 0;
      operations.delete(id);
    }
  }
}
