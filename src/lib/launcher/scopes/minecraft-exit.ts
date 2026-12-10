import Errors from "@/lib/errors";
import Hooks from "@/lib/hooks";
import { log } from "@/lib/logging/log.ts";
import { processLifetime } from "@/lib/processes/core.ts";
import type { MinecraftProcessType } from "@/types/launcher/launch/launch-response.type.ts";

const notified = new WeakSet<object>;
const selected = new WeakSet<object>;
const unmanagedSelections = new Set<string>;

export function claimMinecraftProcess(process: MinecraftProcessType): boolean {
  const lifetime = processLifetime(process);

  if (!lifetime) {
    const key = `${process.token}:${process.pid}`;

    if (unmanagedSelections.has(key)) return false;
    unmanagedSelections.add(key);

    return true;
  }
  if (selected.has(lifetime)) return false;
  selected.add(lifetime);

  return true;
}

export async function notifyMinecraftExit(
  process: MinecraftProcessType,
): Promise<void> {
  const identity = processLifetime(process) ?? process;

  if (notified.has(identity)) return;
  notified.add(identity);
  // Native exit listeners finish playtime synchronously before extensions observe the exit.
  await Promise.resolve();
  await Hooks.catchAsyncVoidHooks({
    "scope": "onMinecraftKill", "toPass": process.pid, "timing": "after",
  });
}

export async function stopMinecraftProcess(
  process: MinecraftProcessType, isLive: () => boolean, exit?: Promise<void>,
): Promise<boolean> {
  if (!isLive()) return false;
  const result = await Hooks.catchAsyncResponseHooks<void>({
    "scope": "onMinecraftKill", "toPass": process, "timing": "before",
  });

  if (result !== "continue" || !isLive()) return false;
  try {
    await process.kill();
  } catch (error) {
    const reason = error instanceof Error ? error.message : error;

    const missing = reason === "no managed process" ||
      reason === `no managed process with pid ${process.pid}`;

    if (missing) {
      if (exit) await exit;
    } else {
      log.error(__PRE_BUNDLED_FILENAME__, `Failed to kill ${process.pid}:`, Errors.prettify(error));
    }

    return false;
  }
  if (exit) await exit;

  return true;
}
