import * as fs from "@tauri-apps/plugin-fs";
import { expect, spyOn, test } from "bun:test";

import { cache, encode, Raw, sha } from "./cache-fixture.ts";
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
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  const response = new Response(new ReadableStream<Uint8Array>({
    start(controller): void {
      stream = controller;
    },
  }));
  const read = response.arrayBuffer.bind(response);

  using bodyRead = spyOn(response, "arrayBuffer").mockImplementation(() => {
    reading.resolve();

    return read();
  });
  using cancel = spyOn(response.body!, "cancel");
  c.fetch.mockImplementationOnce(() => {
    fetching.resolve();

    return headers.promise;
  });
  const cancelled = cachedMetadata({ ...c.request, "signal": controller.signal });

  await fetching.promise;
  headers.resolve(response);
  if (phase === "body") await reading.promise;
  controller.abort();
  try {
    await expect(cancelled).rejects.toBe(controller.signal.reason);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(bodyRead).toHaveBeenCalledTimes(phase === "body" ? 1 : 0);
    const retry = await cachedMetadata(c.request);

    expect(retry.bytes).toEqual(encode(Raw));
    expect(c.fetch).toHaveBeenCalledTimes(2);
  } finally {
    stream.error(new Error("abandoned body"));
  }
});
