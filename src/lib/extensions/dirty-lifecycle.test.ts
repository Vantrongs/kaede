import { expect, mock, test } from "bun:test";

import { extensionStates } from "@/states/extension.ts";
import type { ExtensionType } from "@/types/extensions/extension.type.ts";

mock.module("@/states/global.ts", () => ({
  "globalStates": { "extensions": { "enabled": true } },
}));
mock.module("@/lib/extensions/run-in-unrestricted.ts", () => ({ "runInUnrestricted": mock() }));
mock.module("@/lib/extensions/sandbox/run-in-sandbox.ts", () => ({ "runInSandbox": mock() }));

const { startExtensionSession, setExtensionEnabled } = await import("./dirty-lifecycle.ts");

test.each(["disable", "afterDisable"] as const)("can re-enable after %s throws", async hook => {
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
  const setting = { "enabled": false };
  const api = {
    "enable"      : mock(() => {}),
    "disable"     : mock(async () => {}),
    "afterDisable": mock(async () => {}),
  };
  const endSession = startExtensionSession();

  api[hook].mockRejectedValueOnce(new Error(`${hook} failed`));
  extensionStates.executed.push({ extension, api });
  try {
    await setExtensionEnabled(extension, true, setting);
    await setExtensionEnabled(extension, false, setting);
    expect(api.disable).toHaveBeenCalledTimes(1);
    expect(setting.enabled).toBe(false);
    expect(api.afterDisable).toHaveBeenCalledTimes(hook === "afterDisable" ? 1 : 0);

    await setExtensionEnabled(extension, true, setting);
    expect(api.enable).toHaveBeenCalledTimes(2);
    expect(setting.enabled).toBe(true);
  } finally {
    endSession();
    await setExtensionEnabled(extension, false);
  }
});
