import * as fs from "@tauri-apps/plugin-fs";
import { expect, mock, spyOn, test } from "bun:test";

import { cache, encode, Options, Raw, sha } from "./cache-fixture.ts";
import { cachedMetadata } from "./index.ts";

test("aborting a stale read skips the installed fallback", async () => {
  using c = cache();
  await cachedMetadata({ ...c.request, "ttl": 0 });
  const fallbackPath = c.request.baseDirectory + "/assets/indexes/1.json";
  const controller = new AbortController;

  c.fetch.mockRejectedValueOnce(new Error("offline"));
  using readFile = spyOn(fs, "readFile").mockImplementationOnce(async () => {
    controller.abort();

    return encode("damaged");
  });
  const cancelled = cachedMetadata({
    ...c.request, fallbackPath, "signal"      : controller.signal,
    "expectedHash": { "kind": "sha256", "sum": sha(Raw) },
  });

  await expect(cancelled).rejects.toBeInstanceOf(DOMException);
  await cachedMetadata(c.request);
  expect(readFile).toHaveBeenCalledWith(c.path);
  expect(readFile).not.toHaveBeenCalledWith(fallbackPath);
});

test.each(["headers", "body"])("a retry can fetch after abort during %s", async phase => {
  using c = cache();
  const controller = new AbortController;
  const fetching = Promise.withResolvers<void>();
  const headers = Promise.withResolvers<Response>();
  const reading = Promise.withResolvers<void>();
  const cancel = mock(async () => {
    throw new Error("cancel failed");
  });
  const response = new Response(new ReadableStream<Uint8Array>({
    start(controller): void {
      controller.enqueue(encode("{"));
    },
    pull(): void {
      reading.resolve();
    },
    cancel,
  }, { "highWaterMark": 0 }));

  c.fetch.mockImplementationOnce(() => {
    fetching.resolve();

    return headers.promise;
  });
  const cancelled = cachedMetadata({ ...c.request, "signal": controller.signal });

  await fetching.promise;
  headers.resolve(response);
  if (phase === "body") await reading.promise;
  expect(response.body!.locked).toBe(phase === "body");
  const unhandled = mock();

  process.on("unhandledRejection", unhandled);
  try {
    controller.abort();
    await expect(cancelled).rejects.toBe(controller.signal.reason);
    expect(cancel).toHaveBeenCalledTimes(1);
    const retry = await cachedMetadata(c.request);

    expect(retry.bytes).toEqual(encode(Raw));
    expect(c.fetch).toHaveBeenCalledTimes(2);
    expect(response.body!.locked).toBe(false);
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(unhandled).not.toHaveBeenCalled();
  } finally {
    process.off("unhandledRejection", unhandled);
  }
});

test("a pre-aborted request rejects before reading stale files or fetching", async () => {
  using c = cache();
  await cachedMetadata({ ...c.request, "ttl": 0 });
  c.fetch.mockClear();
  c.fetch.mockRejectedValue(new Error("offline"));
  using stat = spyOn(fs, "lstat");
  stat.mockClear();
  const signal = AbortSignal.abort(new Error("cancelled"));

  await expect(cachedMetadata({ ...c.request, signal })).rejects.toBe(signal.reason);
  expect(stat).not.toHaveBeenCalled();
  expect(c.fetch).not.toHaveBeenCalled();
});

test("a transport AbortError bypasses stale fallback", async () => {
  using c = cache();
  await cachedMetadata({ ...c.request, "ttl": 0 });
  const error = new DOMException("cancelled", "AbortError");

  c.fetch.mockRejectedValueOnce(error);
  await expect(cachedMetadata(c.request)).rejects.toBe(error);
});

test.each(["sole", "one of two", "both"])("cancelling %s metadata waiters", async mode => {
  using c = cache();
  await cachedMetadata({ ...c.request, "ttl": 0 });
  c.fetch.mockClear();
  const started = Promise.withResolvers<AbortSignal | null | undefined>();
  const response = Promise.withResolvers<Response>();

  c.fetch.mockImplementationOnce(async (_url, init) => {
    const signal = init?.signal;

    signal?.addEventListener("abort", () => response.reject(new Error("Request cancelled")));
    started.resolve(signal);

    return response.promise;
  });
  const first = new AbortController;
  const second = new AbortController;
  const one = cachedMetadata({ ...c.request, "signal": first.signal });
  const two = mode === "sole" ? undefined
    : cachedMetadata({ ...c.request, "signal": second.signal });
  const transport = await started.promise;

  if (!transport) throw new Error("Missing transport signal");
  first.abort(new Error("first cancelled"));
  await expect(one).rejects.toBe(first.signal.reason);
  expect(transport.aborted).toBe(mode === "sole");
  if (mode === "both") {
    second.abort();
    await expect(two!).rejects.toBe(second.signal.reason);
    expect(transport.aborted).toBe(true);
  } else if (two) {
    response.resolve(new Response("42"));
    const result = await two;

    expect(result.data).toBe(42);
  }
  expect(c.fetch).toHaveBeenCalledTimes(1);
  if (transport.aborted) {
    c.fetch.mockResolvedValueOnce(new Response("3"));
    const retry = await cachedMetadata(c.request);

    expect(retry.data).toBe(3);
  }
});

test("an aborted queued request lets a retry run after the current writer", async () => {
  using c = cache();
  const response = Promise.withResolvers<Response>();
  const started = Promise.withResolvers<void>();

  c.fetch.mockImplementationOnce(() => {
    started.resolve();

    return response.promise;
  });
  const first = cachedMetadata(c.request);

  await started.promise;
  const controller = new AbortController;
  const other = { ...c.request, "url": c.request.url + "?other" };
  const queued = cachedMetadata({ ...other, "signal": controller.signal });

  controller.abort();
  const retry = cachedMetadata(other);

  await expect(queued).rejects.toBe(controller.signal.reason);
  expect(c.fetch).toHaveBeenCalledTimes(1);
  response.resolve(new Response("1"));
  const [original, next] = await Promise.all([first, retry]);

  expect(original.data).toBe(1);
  expect(next.bytes).toEqual(encode(Raw));
  expect(c.fetch).toHaveBeenCalledTimes(2);
  expect(c.index().entries[Options.relativePath].url).toBe(other.url);
});
