import { mockIPC } from "@tauri-apps/api/mocks";
import { expect, mock, spyOn, test } from "bun:test";
import { reactive, watch } from "vue";

import { Routes } from "@/constants/routes.ts";
import { GlobalInternals } from "@/extendable/global-internals.ts";
import { GlobalObject } from "@/extendable/global-object.ts";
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

function withProfiles(
  run: (files: Map<string, string>, writes: Array<string>) => Promise<void>,
): Promise<void> {
  return withTestWindow(async () => {
    const { initialConfig, baseDirectory, joinDelimiter } = GlobalInternals;
    const files = new Map([["A/config.json", "locked"]]);
    const writes: Array<string> = [];

    mockIPC((command, arguments_) => {
      const { path, contents } = arguments_ as { "path": string; "contents": string };

      if (command === "plugin:fs|exists") return files.has(path);
      if (command === "plugin:fs|read_file") {
        const bytes = files.get(path);

        if (bytes === undefined || bytes === "locked") throw new Error("Cannot read " + path);

        return (new TextEncoder).encode(bytes);
      }
      if (command === "publish_text") {
        writes.push(path);
        files.set(path, contents);

        return;
      }
      throw new Error(command);
    });
    using route = spyOn(Router, "getInitialPage").mockReturnValue(Routes.Home);

    try {
      GlobalInternals.baseDirectory = "A";
      GlobalInternals.joinDelimiter = "/";
      GlobalInternals.initialConfig = await Configs.getSafe();
      declareGlobalStates();
      expect(route).toHaveBeenCalled();
      await run(files, writes);
    } finally {
      Object.assign(GlobalInternals, { initialConfig, baseDirectory, joinDelimiter });
    }
  });
}

test("recovery requires installing the config", () => withProfiles(async (files, writes) => {
  globalStates.locale = "fr";
  await Configs.sync();
  expect(writes).toEqual([]);
  expect(files.get("A/config.json")).toBe("locked");

  const saved = await getDefaultConfig();

  saved.minecraft.windowWidth = 1600;
  const original = JSON.stringify(saved);

  files.set("A/config.json", original);
  await Configs.get();
  await Configs.sync();
  await Configs.getSafe();
  await Configs.sync();
  expect(writes).toEqual([]);
  expect(files.get("A/config.json")).toBe(original);

  GlobalInternals.initialConfig = await Configs.getSafe();
  declareGlobalStates();
  GlobalInternals.initialConfig = await getDefaultConfig();
  await Configs.sync();
  expect(writes).toEqual([]);

  globalStates.locale = "fr";
  await Configs.sync();
  await Configs.sync();
  expect(writes).toEqual(["A/config.json"]);
  expect(JSON.parse(files.get("A/config.json")!)).toMatchObject({
    "minecraft": { "windowWidth": 1600 }, "locale": "fr",
  });
}));

for (const name of ["onConfigFileGet", "onDefaultConfigGet"] as const) {
  test(name + " cannot reuse write permission", () => withProfiles(async (files, writes) => {
    files.set("A/config.json", JSON.stringify(await getDefaultConfig()));
    const supplied = await Configs.get();

    files.set("A/config.json", "locked");
    const hooks = GlobalObject.hooks[name].before;

    hooks.push(async () => ({ "status": "stop", "response": supplied }));
    try {
      GlobalInternals.initialConfig = await Configs.getSafe();
      declareGlobalStates();
      globalStates.locale = "fr";
      await Configs.sync();
      expect(writes).toEqual([]);
      expect(files.get("A/config.json")).toBe("locked");
    } finally {
      hooks.pop();
    }
  }));
}

test("queued writes keep their profile", () => withProfiles(async (files, writes) => {
  const fallback = GlobalInternals.initialConfig;

  globalStates.locale = "fr";
  await Configs.sync();

  GlobalInternals.baseDirectory = "B";
  files.set("B/config.json", JSON.stringify({
    ...await getDefaultConfig(), "config/example": "profile B",
  }));
  const loading = Configs.get();

  GlobalInternals.baseDirectory = "A";
  GlobalInternals.initialConfig = await loading;
  declareGlobalStates();
  globalStates.locale = "ja";
  await Configs.sync();
  expect(writes).toEqual([]);

  GlobalInternals.baseDirectory = "B";
  declareGlobalStates();
  await Configs.sync();
  expect(writes).toEqual([]);

  globalStates.locale = "de";
  await Configs.sync();
  expect(writes).toEqual(["B/config.json"]);
  expect(JSON.parse(files.get("B/config.json")!)).toMatchObject({
    "config/example": "profile B", "locale": "de",
  });

  globalStates.locale = "fr";
  const pending = Configs.sync();

  GlobalInternals.baseDirectory = "A";
  const unbound = Configs.sync();

  GlobalInternals.initialConfig = fallback;
  declareGlobalStates();
  await Promise.all([pending, unbound]);
  globalStates.locale = "ja";
  await Configs.sync();
  expect(writes).toEqual(["B/config.json", "B/config.json"]);
  expect(JSON.parse(files.get("B/config.json")!)).toMatchObject({
    "config/example": "profile B", "locale": "fr",
  });
  expect(files.get("A/config.json")).toBe("locked");
}));
