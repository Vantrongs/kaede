import { expect, test } from "bun:test";

import { browserHarness } from "../../../../../scripts/sandbox-browser/run.ts";

type TimingSample = Record<string, number>;

test("built Worker matches Ark factories and disposes listeners", async () => {
  const harness = await browserHarness();

  try {
    expect(await harness.view.evaluate("aliasIndexContract()")).toBe(true);
    expect(await harness.view.evaluate("launcherMountContract()")).toBe(true);
    expect(await harness.view.evaluate("launcherContract()")).toBe(true);
    expect(await harness.view.evaluate("contract()")).toBe(true);
    expect(await harness.view.evaluate("rootContract()")).toBe(true);
    expect(await harness.view.evaluate("formEventContract()")).toBe(true);
    const counters = async (): Promise<unknown> => {
      const frames = "new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))";

      await harness.view.evaluate(frames);
      await harness.view.cdp("HeapProfiler.collectGarbage");

      return harness.view.cdp("Memory.getDOMCounters");
    };

    for (const mode of ["direct", "ses", "worker"]) {
      const sample = await harness.view.evaluate<TimingSample>(`measure("${mode}", false)`);

      for (const work of ["created", "updated", "event"]) {
        expect(sample[work + "Commit"]).toBeGreaterThanOrEqual(0);
        expect(sample[work + "Frame"]).toBeGreaterThan(sample[work + "Commit"]);
      }
      const before = await counters();

      for (let cycle = 0; cycle < 5; cycle++) {
        const timing = await harness.view.evaluate<TimingSample>(`measure("${mode}", true)`);

        expect(timing.cycleCommit).toBeGreaterThanOrEqual(0);
        expect(timing.cycleFrame).toBeGreaterThan(timing.cycleCommit);
      }
      expect(await counters()).toEqual(before);
    }
  } finally {
    harness.close();
  }
}, 20_000);

test("iframe CSP and Ark enforce the active GET scopes in Chromium", async () => {
  const hits: string[] = [];
  const pixel = Uint8Array.fromBase64(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwC" +
    "AAAAC0lEQVR42mP8/x8AAwMCAO+aLFkAAAAASUVORK5CYII=",
  );
  const server = Bun.serve({
    "hostname": "127.0.0.1", "port": 0,
    fetch(request) {
      hits.push(request.method + " " + new URL(request.url).pathname);

      return new Response(pixel, {
        "headers": { "Content-Type": "image/png", "Cache-Control": "no-store" },
      });
    },
  });

  try {
    const harness = await browserHarness();

    try {
      for (const mode of ["ses", "worker"]) {
        for (const setting of ["none", "get", "post", "dynamic-before", "dynamic-after"]) {
          hits.length = 0;
          const arguments_ = [mode, setting, server.url.origin].map(value => JSON.stringify(value))
            .join(",");
          const source = await harness.view.evaluate(`cspContract(${arguments_})`);
          const allowed = setting === "get" || setting === "dynamic-before";
          const scope = server.url.origin + "/allowed";

          expect(source).toBe(allowed ? scope + " " + scope + "/" : "'none'");
          expect(hits).toEqual(allowed ? ["GET /allowed/pixel.png"] : []);
        }
      }
    } finally {
      harness.close();
    }
  } finally {
    server.stop(true);
  }
}, 15_000);
