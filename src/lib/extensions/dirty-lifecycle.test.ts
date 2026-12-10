import { expect, mock, spyOn, test } from "bun:test";

import { log } from "@/lib/logging/log.ts";
import { extensionStates } from "@/states/extension.ts";
import type { ExtensionType } from "@/types/extensions/extension.type.ts";

mock.module("@/states/global.ts", () => ({
  "globalStates": { "extensions": { "enabled": true } },
}));
mock.module("@/lib/extensions/run-in-unrestricted.ts", () => ({ "runInUnrestricted": mock() }));
mock.module("@/lib/extensions/sandbox/run-in-sandbox.ts", () => ({ "runInSandbox": mock() }));

const { startExtensionSession, setExtensionEnabled } = await import("./dirty-lifecycle.ts");

const extension: ExtensionType = {
  "id"            : "plugin",
  "artifactSha256": "a".repeat(64),
  "codeSha256"    : "b".repeat(64),
  "code"          : "",
  "metadata"      : {
    "type"      : "sandbox",
    "name"      : "plugin",
    "version"   : "1",
    "source"    : "",
    "logo"      : "",
    "authors"   : [],
    "categories": [],
    "languages" : [],
  },
};

test.each(["disable", "afterDisable"] as const)("logs %s failure and re-enables", async hook => {
  const setting = { "enabled": false };
  const api = {
    "enable": mock(() => {
      expect(setting.enabled).toBe(false);
    }),
    "disable"     : mock(async () => {}),
    "afterDisable": mock(async () => {}),
  };
  const endSession = startExtensionSession();

  const logged = spyOn(log, "error");

  api[hook].mockRejectedValueOnce({
    get "name"(): string {
      throw this;
    },
    "message": "hook failed",
  });
  extensionStates.executed.push({ extension, api });
  try {
    await setExtensionEnabled(extension, true, setting);
    await Promise.all([
      setExtensionEnabled(extension, false, setting),
      setExtensionEnabled(extension, true, setting),
    ]);
    expect(logged).toHaveBeenCalledWith(
      __PRE_BUNDLED_FILENAME__,
      hook === "disable" ? "Failed to disable 'plugin':" : "afterDisable failed for 'plugin':",
      expect.stringContaining("Unknown Error: hook failed"),
    );
    expect(api.disable).toHaveBeenCalledTimes(1);
    expect(api.afterDisable).toHaveBeenCalledTimes(hook === "afterDisable" ? 1 : 0);

    expect(api.enable).toHaveBeenCalledTimes(2);
    expect(setting.enabled).toBe(true);
  } finally {
    logged.mockRestore();
    endSession();
    await setExtensionEnabled(extension, false);
  }
});

test("a rejected operation lets the next queued operation run", async () => {
  const failed = setExtensionEnabled(extension, "restore", {
    get "enabled"(): boolean {
      throw new Error("unreadable setting");
    },
  });
  const queued = setExtensionEnabled(extension, false);

  await expect(failed).rejects.toThrow("unreadable setting");
  await expect(queued).resolves.toBeUndefined();
});
