import { afterEach, beforeEach, expect, jest, mock, spyOn, test } from "bun:test";
import { nextTick, reactive, type Ref } from "vue";

import type { LauncherStatusesType } from "@/types/launcher/launch/launch-status.type.ts";

import {
  cleanupHarness, closeKey, documentState, type Element, instances, launchKey,
  launchStatus, mount, noop, overrideGlobals, renderTemplate, setElementText, setHidden,
  startKey, state, translationsKey,
} from "./idle-ui-harness.ts";

afterEach(cleanupHarness);

beforeEach(() => {
  documentState.hidden = false;
  state.selected.currentInstance = "first";
});

test("color styles are isolated and apply positive blur only", async () => {
  const { useConfigColors } = await import("@/composables/use-config-colors.ts");
  const { styles } = useConfigColors();

  const other = useConfigColors().styles;
  const original = other.value.widget.background;

  styles.value.widget.background = "red";
  expect(other.value.widget.background).toBe(original);
  for (const blur of [null, 0, 8]) {
    state.ui.background.blur = state.ui.widget.blur = blur;
    expect(styles.value.overlay.backdropFilter).toBe(blur ? "blur(8px)" : undefined);
    expect(styles.value.widget.backdropFilter).toBe(blur ? "blur(8px)" : undefined);
  }
});

test("video follows initial and changed visibility until unmount", async () => {
  documentState.hidden = true;
  mock.module("@/components/general/base/Image.vue", () => ({ "default": {} }));
  const { "default": background } = await import(
    "@/components/general/layout/GlobalBackground.vue",
  );
  const add = spyOn(documentState, "addEventListener");
  const remove = spyOn(documentState, "removeEventListener");
  const render = await renderTemplate(import.meta.resolve(
    "@/components/general/layout/GlobalBackground.vue",
  ));

  Object.assign(state.ui.background, { "isVideo": true, "image": "one.mp4", "key": "one" });
  const view = mount<{ "video": Ref<Element> }>(background, render);

  await nextTick();
  const video = view.bindings.video.value;

  expect(video.src).toBe("one.mp4");
  expect(video.pause).toHaveBeenCalledTimes(1);
  setHidden(false);
  expect(video.play).toHaveBeenCalledTimes(1);
  setHidden(true);
  expect(video.pause).toHaveBeenCalledTimes(2);
  setHidden(false);
  state.ui.background.key = "two";
  await nextTick();
  const replacement = view.bindings.video.value;

  expect(replacement).not.toBe(video);
  expect(video.pause).toHaveBeenCalledTimes(3);
  expect(replacement.play).toHaveBeenCalledTimes(1);
  state.ui.background.image = "two.mp4";
  await nextTick();
  expect(view.bindings.video.value).toBe(replacement);
  expect(replacement.src).toBe("two.mp4");
  expect(replacement.play).toHaveBeenCalledTimes(2);
  const listener = add.mock.calls.find(([name]) => name === "visibilitychange");

  expect(listener).toBeDefined();
  view.unmount();
  expect(replacement.pause).toHaveBeenCalledTimes(2);
  expect(remove).toHaveBeenCalledWith(...listener!);
  add.mockRestore();
  remove.mockRestore();
  setHidden(false);
  expect(replacement.play).toHaveBeenCalledTimes(2);
});

test("Home accrues only the selected instance's active gameplay time", async () => {
  mock.module("@/components/general/base/MaterialRipple.vue", () => ({ "default": {} }));
  mock.module("@/lib/launcher/scopes/fetching", () => ({ "default": {} }));
  mock.module("@/extendable/global-internals.ts", () => ({ "GlobalInternals": { "logs": {} } }));
  const { "default": launch } = await import("@/components/home/instance/Launch.vue");
  const launches = reactive<Record<string, LauncherStatusesType>>({});

  jest.useFakeTimers({ "now": 0 });
  instances.first = { "playTime": 100 };
  instances.second = { "playTime": 10 };
  const view = mount(launch, "", [[launchKey, launches], [startKey, noop], [closeKey, noop]]);

  expect(jest.getTimerCount()).toBe(0);
  launches.first = launchStatus("first");
  launches.second = launchStatus("second");
  jest.advanceTimersByTime(5000);
  launches.first.launching = launches.second.launching = 2;
  await nextTick();
  jest.advanceTimersByTime(1000);
  expect(instances.first.playTime).toBe(1100);
  setHidden(true);
  expect(jest.getTimerCount()).toBe(0);
  jest.advanceTimersByTime(5300);
  expect(instances.first.playTime).toBe(1100);
  setHidden(false);
  expect(instances.first.playTime).toBe(6400);
  jest.advanceTimersByTime(1000);
  expect(instances.first.playTime).toBe(7400);
  setHidden(true);
  jest.advanceTimersByTime(200);
  state.selected.currentInstance = "second";
  await nextTick();
  expect(instances.first.playTime).toBe(7600);
  expect(jest.getTimerCount()).toBe(0);
  jest.advanceTimersByTime(2400);
  launches.second.launching = 0;
  await nextTick();
  expect(instances.second.playTime).toBe(2410);
  launches.second.launching = 2;
  await nextTick();
  jest.advanceTimersByTime(450);
  view.unmount();
  expect(instances.second.playTime).toBe(2860);
  setHidden(false);
  expect(jest.getTimerCount()).toBe(0);
});

test("the playtime label updates the same element on each tick", async () => {
  mock.module("@/components/general/base/MaterialRipple.vue", () => ({ "default": {} }));
  const { "default": playtime } = await import("@/components/home/instance/CurrentPlaytime.vue");
  const render = await renderTemplate(import.meta.resolve(
    "@/components/home/instance/CurrentPlaytime.vue",
  ));

  instances.first = { "playTime": 1000 };
  mount(playtime, render, [[translationsKey, {}]]);
  const first = setElementText.mock.calls.find(([, text]) => text === "1.0 seconds");

  expect(first).toBeDefined();
  instances.first.playTime += 1000;
  await nextTick();
  const second = setElementText.mock.calls.find(([, text]) => text === "2.0 seconds");

  expect(second?.[0]).toBe(first![0]);
});

test("FPS uses a sliding second, publishes 15 bars and cancels its pending frame", async () => {
  const { "default": counter } = await import(
    "@/components/general/development-mode/FramesPerSecondCounter.vue",
  );
  let pending: FrameRequestCallback;
  let scheduled = 0;
  const cancel = mock(noop);

  overrideGlobals({
    "requestAnimationFrame": (frame: FrameRequestCallback): number => {
      pending = frame;

      return ++scheduled;
    },
    "cancelAnimationFrame": cancel,
  });
  type Readings = {
    "frames": Ref<Array<number>>;
    "limits": Ref<{ "current": number; "peak": string; "latency": string }>;
  };
  const interval = spyOn(globalThis, "setInterval");
  const view = mount<Readings>(counter, "");

  await nextTick();

  pending!(0);
  pending!(10);
  setHidden(true);
  setHidden(false);
  pending!(510);
  expect(view.bindings.limits.value.peak).toBe("16.7");
  for (let now = 520; now <= 2250; now += 5) {
    pending!(now);
  }
  expect(view.bindings.limits.value.current).toBe(200);
  expect(view.bindings.frames.value).toEqual(Array.from({ "length": 15 }, () => 200));
  const published = view.bindings.frames.value;

  pending!(2255);
  expect(view.bindings.frames.value).toBe(published);
  pending!(2272);
  pending!(3772);
  expect(view.bindings.frames.value).toEqual([1]);
  expect(view.bindings.limits.value.peak).toBe("1500.0");
  expect(view.bindings.limits.value.latency).toBe("1500.0");
  view.unmount();
  expect(cancel).toHaveBeenCalledWith(scheduled);
  expect(interval).not.toHaveBeenCalled();
  interval.mockRestore();
});

test("the development overlay restores its dragged position on remount", async () => {
  const vueuse = await import("@vueuse/core");
  const draggable = spyOn(vueuse, "useDraggable");
  const { "default": overlay } = await import(
    "@/components/general/development-mode/DevelopmentMode.vue",
  );
  const first = mount(overlay, "container");
  const options = draggable.mock.calls[0][1]!;
  const dragged = { "x": 120, "y": 80 };

  options.onMove!(dragged, new Event("pointermove") as PointerEvent);
  first.unmount();
  const second = mount<{ "style": Ref<string> }>(overlay, "container");

  expect(second.bindings.style.value).toContain("left: 120px");
  expect(second.bindings.style.value).toContain("top: 80px");
  second.unmount();
  draggable.mockRestore();
});
