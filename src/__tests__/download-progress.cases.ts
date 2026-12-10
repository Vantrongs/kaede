import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { markRaw, nextTick, reactive } from "vue";

import type { DownloadSnapshotType } from "@/types/launcher/artifacts/download.type.ts";

import {
  cleanupHarness, type Element, instances, invoke, launchKey, launchStatus, render, state,
  trackLayoutListeners, translationsKey,
} from "./idle-ui-harness.ts";

type FindProgress = (suffix: string) => Element | undefined;
async function renderProgress(
  launches: Record<string, ReturnType<typeof launchStatus>>,
): Promise<FindProgress> {
  const { "default": progress } = await import("@/components/general/layout/LaunchProgress.vue");
  const { root } = render(progress, {}, [[launchKey, launches], [translationsKey, {}]]);

  return (suffix: string) => root.findById("__layout__launch-progress-" + suffix);
}

afterEach(cleanupHarness);
beforeEach(() => {
  state.selected.currentInstance = "first";
  instances.first = instances.second = { "playTime": 0 };
});

function pointer(type: string, x: number): Event {
  return Object.assign(new Event(type), { "button": 0, "clientX": x, "clientY": 20 });
}

test("download card releases its observers and drag listeners when deselected", async () => {
  const { listeners, observers, events } = trackLayoutListeners();
  const launches = reactive<Record<string, ReturnType<typeof launchStatus>>>({});
  const find = await renderProgress(launches);
  const counts = (): Array<number> => [
    observers.size, listeners("resize"), listeners("pointermove"), listeners("pointerup"),
  ];

  expect(counts()).toEqual([0, 0, 0, 0]);
  launches.first = launchStatus("first");
  await nextTick();
  expect(counts()).toEqual([1, 1, 1, 1]);
  const card = find("downloads-count")!;


  expect(card.props.style).toMatchObject({ "transform": "translate(480px, 16px)" });
  card.dispatchEvent(pointer("pointerdown", 10));
  events.dispatchEvent(pointer("pointermove", 40));
  await nextTick();
  expect(card.props.style).toMatchObject({ "transform": "translate(30px, 0px)" });
  expect(find("bar-text")).toBeDefined();
  state.selected.currentInstance = "second";
  await nextTick();
  expect(find("downloads-count")).toBeUndefined();
  expect(counts()).toEqual([0, 0, 0, 0]);
});

test.each([0, 1, 2] as const)("launch state %i polls nonempty Maps", async launching => {
  const launches = reactive({ "first": launchStatus("first") });
  const status = launches.first;

  status.launching = launching;
  const interval = spyOn(globalThis, "setInterval");
  const clear = spyOn(globalThis, "clearInterval");
  const find = await renderProgress(launches);

  expect(interval).not.toHaveBeenCalled();

  const current = status.downloads.current;
  const tuple: [number, number] = [0, 1_048_576];

  current.set("artifact", tuple);
  expect(current.get("artifact")).toBe(tuple);
  await nextTick();
  expect(interval).toHaveBeenCalledTimes(1);
  expect(find("current-downloads")?.text.trim()).toBe("Downloading 1 objects");
  expect(find("current-speed")?.text.trim()).toBe("1.00 MB/s");
  const [tick, period] = interval.mock.calls[0];

  expect(period).toBe(100);
  tuple[1] *= 2;
  tick();
  await nextTick();
  expect(find("current-speed")?.text.trim()).toBe("2.00 MB/s");
  current.delete("artifact");
  await nextTick();
  expect(clear).toHaveBeenCalledWith(interval.mock.results[0].value);
  expect(find("current-downloads")?.text.trim()).toBeUndefined();
  expect(find("current-speed")?.text.trim()).toBeUndefined();
});

test("post-install artifacts poll at state 0 and clean only their own entries", async () => {
  const { concurrentlyDownload } = await import("@/lib/network/concurrently-download.ts");
  const launches = reactive({ "first": launchStatus("first") });
  const status = launches.first;
  const find = await renderProgress(launches);

  status.launching = 0;

  status.downloads.current = (new Map);
  const original = status.downloads.current;
  let emit!: (snapshot: DownloadSnapshotType) => void;
  const report = Promise.withResolvers<object>();

  invoke.mockImplementationOnce(async (_, arguments_) => {
    emit = (arguments_ as { "onProgress": { "onmessage": typeof emit } }).onProgress.onmessage;

    return report.promise;
  });
  const batch = concurrentlyDownload({
    "statuses"   : status, "entries"    : ["a", "external"].map(path => ({ "url": path, path })),
    "label"      : "", "concurrency": 2,
  });
  const snapshot: DownloadSnapshotType = {
    "current": { "a": [1, 1_048_576], "external": [0, 0] }, "success": 0, "failed": 0,
  };

  emit(snapshot);
  await nextTick();
  expect(find("current-speed")?.text.trim()).toBe("1.00 MB/s");
  expect(original.get("a")).toEqual([1, 1_048_576]);
  original.set("external", [7, 70]);
  status.downloads.current = new Map([["a", [7, 3_145_728]]]);
  const foreign = status.downloads.current.get("a");

  emit({ ...snapshot, "current": { "a": [2, 12] } });
  expect(original.has("a")).toBe(false);
  expect(status.downloads.current.get("a")).toBe(foreign);
  report.resolve({ "cancelled": true, "success": 0, "failed": 0 });
  await batch;
  emit(snapshot);
  expect([...original.entries()]).toEqual([["external", [7, 70]]]);
  expect(status.downloads.current.get("a")).toBe(foreign);
});

test.each(["plain", "markRaw", "frozen"])("polls a retained %s Map while selected", async kind => {
  const launches = reactive({ "first": launchStatus("first"), "second": launchStatus("second") });
  const managed = launches.first.downloads.current;
  const legacy = new Map<string, [number, number]>;

  if (kind === "markRaw") {
    markRaw(legacy);
  } else if (kind === "frozen") {
    Object.freeze(legacy);
  }
  const interval = spyOn(globalThis, "setInterval");
  const clear = spyOn(globalThis, "clearInterval");
  const find = await renderProgress(launches);

  expect(interval).not.toHaveBeenCalled();
  launches.first.downloads.current = legacy;
  await nextTick();
  const [tick] = interval.mock.calls[0];

  legacy.set("first", [0, 1_048_576]);
  tick();
  await nextTick();
  expect(find("current-speed")?.text.trim()).toBe("1.00 MB/s");
  expect(find("current-downloads")?.text.trim()).toBe("Downloading 1 objects");
  legacy.clear();
  tick();
  await nextTick();
  expect(find("current-speed")?.text.trim()).toBeUndefined();
  expect(find("current-downloads")?.text.trim()).toBeUndefined();

  legacy.set("first", [0, 1_048_576]);
  tick();
  await nextTick();
  const second = launches.second.downloads.current;

  second.set("foo", [0, 1_048_576]);
  second.set("bar", [0, 2_097_152]);
  state.selected.currentInstance = "second";
  await nextTick();
  expect(clear).toHaveBeenCalledWith(interval.mock.results[0].value);
  expect(find("current-downloads")?.text.trim()).toBe("Downloading 2 objects");
  expect(find("current-speed")?.text.trim()).toBe("3.00 MB/s");
  state.selected.currentInstance = "first";
  instances.first = instances.second = { "playTime": 0 };
  await nextTick();
  expect(find("current-downloads")?.text.trim()).toBe("Downloading 1 objects");
  launches.first.downloads.current = managed;
  await nextTick();
  expect(find("current-downloads")?.text.trim()).toBeUndefined();
  expect(find("current-speed")?.text.trim()).toBeUndefined();
  expect(clear).toHaveBeenCalledWith(interval.mock.results[2].value);
  expect(interval).toHaveBeenCalledTimes(3);
});

test("switching instances sharing an active Map samples before the next tick", async () => {
  const launches = reactive({ "first": launchStatus("first"), "second": launchStatus("second") });
  const shared = launches.first.downloads.current;
  const tuple: [number, number] = [0, 1_048_576];

  shared.set("artifact", tuple);
  launches.second.downloads.current = shared;
  const find = await renderProgress(launches);

  expect(find("current-speed")?.text.trim()).toBe("1.00 MB/s");
  tuple[1] *= 2;
  state.selected.currentInstance = "second";
  await nextTick();
  expect(find("current-speed")?.text.trim()).toBe("2.00 MB/s");
});
