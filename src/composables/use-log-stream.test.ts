import { setImmediate } from "node:timers/promises";

import { mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { type App, createRenderer, nextTick, ref } from "vue";

import { IpcLogError } from "@/__mocks__/log.ts";
import { useLogStream } from "@/composables/use-log-stream.ts";
import { BrowserLogBuffer, GlobalInternals } from "@/extendable/global-internals.ts";
import Browser from "@/lib/browser";
import Logging from "@/lib/logging";

const { createApp } = createRenderer({
  "createComment" : () => ({}),
  "createElement" : () => ({}),
  "createText"    : () => ({}),
  "insert"        : () => {},
  "remove"        : () => {},
  "patchProp"     : () => {},
  "setText"       : () => {},
  "setElementText": () => {},
  "parentNode"    : () => null,
  "nextSibling"   : () => null,
});

let app: App | undefined;
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");

beforeEach(() => {
  Object.defineProperty(globalThis, "window", { "value": { crypto }, "configurable": true });
  mockIPC(() => {});
});

afterEach(() => {
  app?.unmount();
  app = undefined;

  if (originalWindow) {
    Object.defineProperty(globalThis, "window", originalWindow);
  } else {
    Reflect.deleteProperty(globalThis, "window");
  }
});

function mountStream(active = ref(true)): ReturnType<typeof useLogStream> {
  let stream!: ReturnType<typeof useLogStream>;

  app = createApp({
    setup() {
      stream = useLogStream(() => active.value);
    },
    "render": () => null,
  });
  app.mount({});

  return stream;
}

test("only the mounted launcher view owns a stream and stale starts are skipped", async () => {
  const active = ref(false);
  const first = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
  const firstStop = Promise.withResolvers<void>();

  using stream = spyOn(Logging, "streamLogs")
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise);
  using stop = spyOn(Logging, "stopStreamingLogs")
    .mockReturnValueOnce(firstStop.promise)
    .mockResolvedValue();

  mountStream(active);
  await setImmediate();
  expect(stream).toHaveBeenCalledTimes(0);

  active.value = true;
  await setImmediate();
  expect(stream).toHaveBeenCalledTimes(1);

  active.value = false;
  await nextTick();
  expect(stop.mock.calls).toEqual([[stream.mock.calls[0][1]]]);

  active.value = true;
  await nextTick();
  active.value = false;
  await nextTick();
  active.value = true;
  await nextTick();
  first.resolve();
  await setImmediate();
  expect(stream).toHaveBeenCalledTimes(1);
  firstStop.resolve();
  await setImmediate();
  expect(stream).toHaveBeenCalledTimes(2);
  expect(stream.mock.calls[1][1]).not.toBe(stream.mock.calls[0][1]);

  active.value = false;
  await nextTick();
  active.value = true;
  await nextTick();
  app!.unmount();
  app = undefined;
  second.resolve();
  await setImmediate();
  expect(stream).toHaveBeenCalledTimes(2);
  expect(stop.mock.calls).toEqual(stream.mock.calls.map(([, id]) => [id]));
});

test("reactivation replaces a pending stream after all its stops reject", async () => {
  const active = ref(true);
  const first = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();

  using stream = spyOn(Logging, "streamLogs")
    .mockReturnValueOnce(first.promise)
    .mockImplementationOnce(() => {
      // LogTail::begin cancels the previous tail when the replacement starts.
      first.resolve();

      return second.promise;
    });
  using stop = spyOn(Logging, "stopStreamingLogs").mockRejectedValue(new Error("IPC unavailable"));

  try {
    const viewer = mountStream(active);

    await setImmediate();
    active.value = false;
    await setImmediate();
    active.value = true;
    await setImmediate();

    expect(stream).toHaveBeenCalledTimes(2);
    const [[oldChannel, oldId], [channel, id]] = stream.mock.calls;
    const attempts = stop.mock.calls.length;

    expect(attempts).toBeGreaterThan(0);
    expect(stop.mock.calls.every(([target]) => target === oldId)).toBe(true);
    stop.mockResolvedValue();
    channel.onmessage({ "type": "snapshot", "data": ["new"] });
    oldChannel.onmessage({ "type": "snapshot", "data": ["stale"] });
    await setImmediate();
    expect(viewer.lines.value.list).toEqual(["new"]);
    expect(stop).toHaveBeenCalledTimes(attempts);

    active.value = false;
    await setImmediate();
    expect(stop.mock.calls.slice(attempts)).toEqual([[id]]);
  } finally {
    first.resolve();
    second.resolve();
    await setImmediate();
  }
});

test("a microtask deactivation before start skips the stream command", async () => {
  const active = ref(false);
  const invoke = mock();

  mockIPC(invoke);
  mountStream(active);
  active.value = true;
  queueMicrotask(() => {
    active.value = false;
  });
  await setImmediate();

  expect(invoke).not.toHaveBeenCalled();
});

test("stream, stop and error-reporting IPC can reject without an unhandled rejection", async () => {
  using logError = spyOn(Logging.log, "error").mockImplementation(IpcLogError);
  const active = ref(true);
  const running = Promise.withResolvers<void>();
  const calls: string[] = [];
  const onRejection = mock();

  mockIPC(command => {
    calls.push(command);
    if (command === "stream_logs") {
      return running.promise;
    }

    throw new Error(command);
  });

  process.on("unhandledRejection", onRejection);
  try {
    mountStream(active);
    await setImmediate();
    active.value = false;
    await setImmediate();
    running.reject(new Error("stream_logs"));
    await setImmediate();
    expect(logError.mock.calls.map(call => call.join(" "))).toEqual(expect.arrayContaining([
      expect.stringContaining("stop_log_stream"), expect.stringContaining("stream_logs"),
    ]));
    const reports = calls.filter(command => command === "plugin:log|log");

    expect(reports).toHaveLength(logError.mock.calls.length);
    expect(onRejection).not.toHaveBeenCalled();
  } finally {
    process.off("unhandledRejection", onRejection);
  }
});

test("IPC rejections are logged and the next activation can restart", async () => {
  const active = ref(true);
  const running = Promise.withResolvers<void>();

  using errors = spyOn(Logging.log, "error").mockImplementation(() => {});
  using stream = spyOn(Logging, "streamLogs")
    .mockRejectedValueOnce(new Error("stream rejected"))
    .mockReturnValueOnce(running.promise)
    .mockResolvedValue();
  using stop = spyOn(Logging, "stopStreamingLogs")
    .mockRejectedValueOnce(new Error("stop rejected"))
    .mockImplementation(async () => {
      running.resolve();
    });

  mountStream(active);
  await setImmediate();
  expect(errors.mock.calls.map(call => call.join(" "))).toEqual([
    expect.stringContaining("stream rejected"),
  ]);

  active.value = false;
  await nextTick();
  active.value = true;
  await setImmediate();
  active.value = false;
  await setImmediate();
  expect(errors.mock.calls[1]?.join(" ")).toContain("stop rejected");
  expect(stop.mock.calls).toEqual([[stream.mock.calls[1][1]], [stream.mock.calls[1][1]]]);

  active.value = true;
  await setImmediate();
  expect(stream).toHaveBeenCalledTimes(3);
  expect(errors).toHaveBeenCalledTimes(2);
});

test("unmount stops a live stream even if Rust registers it after the first stop", async () => {
  const running = Promise.withResolvers<void>();

  using stream = spyOn(Logging, "streamLogs").mockReturnValue(running.promise);
  using stop = spyOn(Logging, "stopStreamingLogs").mockResolvedValue();

  mountStream();
  await setImmediate();

  const [[channel, id]] = stream.mock.calls;

  app!.unmount();
  app = undefined;
  expect(stop.mock.calls).toEqual([[id]]);
  mountStream();
  await setImmediate();
  expect(stream).toHaveBeenCalledTimes(1);
  channel.onmessage({ "type": "snapshot", "data": [] });
  await setImmediate();
  expect(stop.mock.calls).toEqual([[id], [id]]);
  running.resolve();
  await setImmediate();
  expect(stream).toHaveBeenCalledTimes(2);
});

test("browser activation reads the latest buffer and observes subsequent edits", async () => {
  using browser = spyOn(Browser, "detectIsBrowser").mockReturnValue(true);
  const original = BrowserLogBuffer.value;
  const active = ref(false);

  try {
    GlobalInternals.logsInBrowser = ["first"];
    const stream = mountStream(active);

    expect(stream.lines.value.list).toEqual([]);

    active.value = true;
    await nextTick();
    expect(stream.lines.value.list).toEqual(["first"]);
    GlobalInternals.logsInBrowser[0] = "edited";
    await nextTick();
    expect(stream.lines.value.revision).toBe(1);

    active.value = false;
    await nextTick();
    GlobalInternals.logsInBrowser = ["second"];
    await nextTick();
    expect(stream.lines.value.list).toEqual(["edited"]);

    active.value = true;
    await nextTick();
    expect(stream.lines.value.list).toEqual(["second"]);
    expect(browser).toHaveBeenCalledTimes(1);
  } finally {
    BrowserLogBuffer.value = original;
  }
});
