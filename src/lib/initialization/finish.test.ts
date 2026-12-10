import * as core from "@tauri-apps/api/core";
import { expect, spyOn, test } from "bun:test";

import { GlobalInternals } from "@/extendable/global-internals.ts";

import { finish } from "./finish.ts";

test("the default Java major stays unknown until initialization reports it", async () => {
  const report = Promise.withResolvers<unknown>();

  using invoke = spyOn(core, "invoke").mockReturnValue(report.promise);
  const initializing = finish({ "baseDirectory": "/launcher" });
  const pendingMajor = GlobalInternals.javaMajor;

  try {
    report.resolve({
      "createdDirectories": [], "javaMajor": 21, "javaMajorSource": "release-file",
    });
    await initializing;

    expect(invoke.mock.calls[0][0]).toBe("finalize_initialization");
    expect(pendingMajor).toBeUndefined();
    expect(GlobalInternals.javaMajor).toBe(21);
  } finally {
    delete GlobalInternals.javaMajor;
  }
});

test("an unresolved startup probe leaves the default Java major unknown", async () => {
  using invoke = spyOn(core, "invoke").mockResolvedValue({
    "createdDirectories": [], "javaMajor": null, "javaMajorSource": "unresolved",
  });

  try {
    await finish({ "baseDirectory": "/launcher" });
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(GlobalInternals.javaMajor).toBeUndefined();
  } finally {
    delete GlobalInternals.javaMajor;
  }
});
