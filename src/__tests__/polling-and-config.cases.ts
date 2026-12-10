import { setImmediate as flushPromises } from "node:timers/promises";

import { afterEach, expect, jest, mock, spyOn, test } from "bun:test";
import { nextTick, type Ref } from "vue";

import { log } from "@/lib/logging/log.ts";

import { cleanupHarness, documentState, mount, setHidden, state } from "./idle-ui-harness.ts";

afterEach(() => {
  cleanupHarness();
  documentState.hidden = false;
});

test.each([
  ["CpuUsage", "usage", "31.00"],
  ["MemoryUsage", "memory", { "used": "2.00", "total": "8.00" }],
] as const)("%s discards hidden and unmounted polls", async (name, field, sample) => {
  let pending = Promise.withResolvers<typeof sample>();
  const read = mock(() => pending.promise);

  mock.module("@/lib/development-mode", () => ({
    "default": { [`get${name}`]: read },
  }));
  const path = `@/components/general/development-mode/${name}.vue`;
  const { "default": component } = await import(path);
  const error = spyOn(log, "error");

  jest.useFakeTimers();
  documentState.hidden = true;
  const view = mount<Record<string, Ref<unknown>>>(component, "");
  const reading = view.bindings[field];
  const initial = reading.value;

  await nextTick();
  expect(jest.getTimerCount()).toBe(0);
  jest.advanceTimersByTime(3000);
  expect(read).not.toHaveBeenCalled();
  setHidden(false);
  expect(read).toHaveBeenCalledTimes(1);
  jest.advanceTimersByTime(3000);
  setHidden(true);
  expect(jest.getTimerCount()).toBe(0);
  setHidden(false);
  expect(read).toHaveBeenCalledTimes(1);
  const stale = pending;

  pending = Promise.withResolvers<typeof sample>();
  stale.resolve(sample);
  await flushPromises();
  expect(reading.value).toEqual(initial);
  expect(read).toHaveBeenCalledTimes(2);
  pending.resolve(sample);
  await flushPromises();
  expect(reading.value).toEqual(sample);

  pending = Promise.withResolvers<typeof sample>();
  jest.advanceTimersByTime(1000);
  pending.reject(new Error("IPC failed"));
  await flushPromises();
  expect(error.mock.calls.flat()).toContain("Error: IPC failed");

  pending = Promise.withResolvers<typeof sample>();
  jest.advanceTimersByTime(1000);
  expect(read).toHaveBeenCalledTimes(4);
  view.unmount();
  expect(jest.getTimerCount()).toBe(0);
  pending.resolve(sample);
  await flushPromises();
  pending = Promise.withResolvers<typeof sample>();
  const visible = mount<Record<string, Ref<unknown>>>(component, "");

  expect(read).toHaveBeenCalledTimes(5);
  visible.unmount();
  pending.resolve(sample);
  await flushPromises();
  expect(visible.bindings[field].value).toEqual(initial);
  setHidden(true);
  setHidden(false);
  expect(read).toHaveBeenCalledTimes(5);
});

test.each(["resolves", "rejects"])("a CPU widget remount shares a read that %s", async outcome => {
  const first = Promise.withResolvers<string>();
  const next = Promise.withResolvers<string>();
  const read = mock(() => next.promise).mockImplementationOnce(() => first.promise);

  mock.module("@/lib/development-mode", () => ({ "default": { "getCpuUsage": read } }));
  const { "default": cpu } = await import("@/components/general/development-mode/CpuUsage.vue");
  const error = spyOn(log, "error");

  jest.useFakeTimers();
  const old = mount<{ "usage": Ref<string> }>(cpu, "");

  expect(read).toHaveBeenCalledTimes(1);
  old.unmount();
  const current = mount<{ "usage": Ref<string> }>(cpu, "");

  jest.advanceTimersByTime(2000);
  expect(read).toHaveBeenCalledTimes(1);
  if (outcome === "rejects") {
    first.reject(new Error("IPC failed"));
  } else {
    first.resolve("31.00");
  }
  await flushPromises();
  expect(error).toHaveBeenCalledTimes(outcome === "rejects" ? 1 : 0);
  expect(old.bindings.usage.value).toBe("...");
  expect(current.bindings.usage.value).toBe(outcome === "rejects" ? "..." : "31.00");

  jest.advanceTimersByTime(1000);
  expect(read).toHaveBeenCalledTimes(2);
  next.resolve("42.00");
  await flushPromises();
  expect(current.bindings.usage.value).toBe("42.00");
});

test("config sync ignores log visibility and watches persisted fields deeply", async () => {
  const sync = mock(() => {});

  mock.module("@/lib/configs", () => ({ "default": { sync } }));
  const { watchConfigSync } = await import("@/lib/watchers/watch-config-sync.ts");
  const config = Object.assign(state, {
    "java": [{ "label": "Java", "path": "java" }],
    "logs": {
      "show"      : false, "filtering" : "", "mode"      : "kaede-launcher", "lineHeight": 12,
      "partsShown": { "level": true }, "partsSize" : { "level": 5 },
    },
    "config/example": { "value": 0 },
  });

  jest.useFakeTimers();
  const stop = watchConfigSync();

  try {
    config.logs.show = true;
    await nextTick();
    expect(jest.getTimerCount()).toBe(0);
    const changes = [
      (): string => config.logs.filtering = "error",
      (): string => config.logs.mode = "first",
      (): number => config.logs.partsSize.level++,
      (): number => config.logs.lineHeight++,
      (): string => config.java[0].path = "jdk/bin/java",
      (): boolean => config.logs.partsShown.level = false,
      (): number => config["config/example"].value++,
    ];

    for (const change of changes) {
      change();
      await nextTick();
      jest.advanceTimersByTime(300);
      expect(sync).toHaveBeenCalledTimes(1);
      sync.mockClear();
    }
  } finally {
    stop();
  }
});
