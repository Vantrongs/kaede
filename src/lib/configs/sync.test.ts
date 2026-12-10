import { mockIPC } from "@tauri-apps/api/mocks";
import { expect, mock, spyOn, test } from "bun:test";
import { reactive, watch } from "vue";

import { Routes } from "@/constants/routes.ts";
import { GlobalInternals } from "@/extendable/global-internals.ts";
import Configs from "@/lib/configs";
import Router from "@/lib/router";
import { declareGlobalStates, globalStates } from "@/states/global.ts";

import { withTestWindow } from "../../../scripts/setup-tests.ts";
import { getDefaultConfig } from "./scopes/get-default-config.ts";
import { createStateSync, projectConfig } from "./sync.ts";

for (const show of [true, false]) {
  test(`Zero boot writes for logs.show=${show}`, () => withTestWindow(async () => {
    const requests: Array<string> = [];

    mockIPC(cmd => {
      requests.push(cmd);
    });
    const saved = await getDefaultConfig();

    saved.logs.mode = "previous-instance";
    saved.logs.show = show;
    const current = structuredClone(saved);

    current.logs.mode = "kaede-launcher";
    const sync = createStateSync("config.json", () => saved, () => current, projectConfig);

    await sync();
    expect(requests).toEqual([]);
    current.locale = "fr";
    await sync();
    expect(requests).toEqual(["publish_text"]);
  }));
}

test("only persisted log settings trigger config synchronization", async () => {
  const states = reactive(await getDefaultConfig());
  const changed = mock(() => {});
  const stop = watch(() => projectConfig(states), changed, { "deep": true, "flush": "sync" });

  try {
    states.logs.show = true;
    states.logs.mode = "previous-instance";
    expect(changed).not.toHaveBeenCalled();
    states.logs.partsShown.level = false;
    expect(changed).toHaveBeenCalledTimes(1);
    Object.assign(states.logs, { "extensionSetting": "custom" });
    expect(changed).toHaveBeenCalledTimes(2);
    expect(projectConfig(states).logs).toHaveProperty("extensionSetting", "custom");
  } finally {
    stop();
  }
});

test("sync preserves unreadable config until a successful read", () => withTestWindow(async () => {
  const original = GlobalInternals.initialConfig;
  let stored = "{unreadable";
  const writes: Array<string> = [];

  mockIPC((command, arguments_) => {
    if (command === "plugin:fs|read_file") throw new Error("locked");
    if (command === "plugin:fs|exists") return true;
    if (command === "publish_text") {
      stored = (arguments_ as { "contents": string }).contents;
      writes.push(stored);

      return;
    }
    throw new Error(command);
  });
  using route = spyOn(Router, "getInitialPage").mockReturnValue(Routes.Home);

  try {
    GlobalInternals.initialConfig = await Configs.getSafe();
    declareGlobalStates();
    expect(route).toHaveBeenCalled();
    globalStates.locale = "fr";
    await Configs.sync();
    expect(stored).toBe("{unreadable");
    expect(writes).toHaveLength(0);

    const parsedFile = { "status": "loaded" as const, "data": GlobalInternals.initialConfig };

    Object.assign(globalStates.logs, { "extensionSetting": "custom" });
    await Configs.get({ parsedFile });
    await Configs.sync();
    expect(writes).toHaveLength(0);
    await Configs.getSafe({ "baseDirectory": "another-profile", parsedFile });
    await Configs.sync();
    expect(writes).toHaveLength(0);
    await Configs.getSafe({ parsedFile });
    await Configs.sync();
    expect(writes).toHaveLength(1);
    expect(JSON.parse(stored).logs.extensionSetting).toBe("custom");
    expect(JSON.parse(stored).locale).toBe("fr");
  } finally {
    GlobalInternals.initialConfig = original;
  }
}));
