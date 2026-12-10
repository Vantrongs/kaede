/*
 * Kaede, a Minecraft Launcher
 * Copyright (C) 2026  windstone <notwindstone@gmail.com> and contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

import * as fs from "@tauri-apps/plugin-fs";
import { expect, mock, spyOn, test } from "bun:test";

import { declareTestGlobalStates } from "@/__mocks__/declare-global-states.ts";
import { GlobalInternals } from "@/extendable/global-internals.ts";
import { getDefaultConfig } from "@/lib/configs/scopes/get-default-config.ts";
import { readGrant, readRawPermissions, writeGrant } from "@/lib/permissions/grant-store.ts";
import type { ConfigType } from "@/types/configs/config.type.ts";

const defaultConfig: ConfigType = await getDefaultConfig();

// 'handleJsonFile' returns the actually stored config; reassigned by every test case
let currentFetchedConfig: unknown;

/*
 * Unlike 'vi.mock', 'mock.module' is not hoisted, so it only has to be registered
 * before the dynamic import of the module under test. The factory closures read
 * 'currentFetchedConfig' at call time, which replaces the old 'vi.doMock' dance.
 *
 * Note: 'bun test' runs all test files in a single process with a shared module
 * registry, so these mocks leak into test files that run later. Tests that import
 * concrete scope files instead of the '@/lib/...' barrels stay unaffected.
 */
mock.module("@/lib/file-manager", () => ({
  "default": {
    "handleJsonFile"  : async (): Promise<unknown> => currentFetchedConfig,
    "join"            : (): string => "",
    "getBaseDirectory": (): string => "",
  },
}));
mock.module("@/lib/configs/scopes/regenerate-config-file.ts", () => ({
  // 'regenerateConfigFile' returns a default config
  "regenerateConfigFile": async (): Promise<unknown> => defaultConfig,
}));

const testData: Array<{
  "label"    : string;
  "arguments": {
    "fetchedConfig": unknown;
  };
  "output": unknown;
}> = [
  {
    "label"    : "Empty Object",
    "arguments": {
      "fetchedConfig": {},
    },
    "output": defaultConfig,
  },
  {
    "label"    : "Extra Fields",
    "arguments": {
      "fetchedConfig": {
        ...defaultConfig,
        "ui": {
          ...defaultConfig.ui,
          "apparently": "extra fields are going to pass the validation. i " +
            "spent 2 days thinking why my tests were broken xd",
        },
        "TUYU": "is awesome",
      },
    },
    "output": {
      ...defaultConfig,
      "ui": {
        ...defaultConfig.ui,
        "apparently": "extra fields are going to pass the validation. i " +
          "spent 2 days thinking why my tests were broken xd",
      },
      "TUYU": "is awesome",
    },
  },
  {
    "label"    : "Number as a String",
    "arguments": {
      "fetchedConfig": {
        ...defaultConfig,
        "minecraft": {
          // 'windowHeight' should have a 'number' type
          "windowHeight": "480",
          "windowWidth" : 854,
          "add"         : {
            "jvmArguments" : [],
            "gameArguments": [],
          },
          "remove": {
            "jvmArguments" : [],
            "gameArguments": [],
          },
        },
      },
    },
    "output": defaultConfig,
  },
  {
    "label"    : "Different 'ui.background.image' Value",
    "arguments": {
      "fetchedConfig": {
        ...defaultConfig,
        "ui": {
          ...defaultConfig.ui,
          "background": {
            ...defaultConfig.ui.background,
            "image": "some-url",
          },
        },
      },
    },
    "output": {
      ...defaultConfig,
      "ui": {
        ...defaultConfig.ui,
        "background": {
          ...defaultConfig.ui.background,
          "image": "some-url",
        },
      },
    },
  },
  {
    "label"    : "Non-object (0)",
    "arguments": {
      "fetchedConfig": 0,
    },
    "output": defaultConfig,
  },
  {
    "label"    : "Non-object (\"\")",
    "arguments": {
      "fetchedConfig": "",
    },
    "output": defaultConfig,
  },
];

const { getMain } = await import("./get-main.ts");

for (const { label, "arguments": testArguments, output } of testData) {
  const testName = `Get Config File: ${label}`;

  test(testName, async () => {
    currentFetchedConfig = testArguments.fetchedConfig;

    // These 'expect' tests throw an error on test fail which completely destroys next tests
    expect(
      JSON.stringify(await getMain()),
    ).toBe(
      JSON.stringify(output),
    );
  });
}

for (const [hook, load] of [
  ["onConfigFileGet", getMain], ["onDefaultConfigGet", getDefaultConfig],
] as const) {
  test(`normalizes frozen ${hook} results without changing the hook's config`, async () => {
    const { GlobalObject } = await import("@/extendable/global-object.ts");
    const permissions = Object.freeze({ "plugin": { "__v_skip": true, "time::date": false } });
    const extensions = Object.freeze({ ...defaultConfig.extensions, permissions });
    const config = Object.freeze({ ...defaultConfig, extensions });
    const hooks = GlobalObject.hooks[hook].before;

    hooks.push(async () => ({ "status": "stop", "response": config }));
    try {
      const loaded = await load();

      expect(loaded.extensions.permissions).toStrictEqual({ "plugin": { "time::date": false } });
      expect(config.extensions.permissions.plugin.__v_skip).toBe(true);
    } finally {
      hooks.pop();
    }
  });
}

test("artifact and legacy grants round-trip through global state and config sync", async () => {
  const { sync } = await import("./sync.ts");
  const first = `artifact/${"a".repeat(64)}`;
  const second = `artifact/${"b".repeat(64)}`;
  const permissions = JSON.parse(`{
    "${first}": {
      "__v_isRef": true, "time::date": true, "log::read": {"__v_isRef": true, "value": true}
    },
    "${second}": {"__v_skip": true, "log::read": true, "time::date": false, "__proto__": true},
    "hasOwnProperty": {"time::date": false},
    "__v_raw": {"log::read": true},
    "__proto__": {"time::date": true},
    "empty": {"__v_isRef": true, "value": {}}
  }`);
  const config = { ...defaultConfig, "extensions": { ...defaultConfig.extensions, permissions } };
  const expected = {
    [first]         : { "time::date": true },
    [second]        : { "log::read": true, "time::date": false },
    "hasOwnProperty": { "time::date": false },
  };
  const loaded = await getMain({
    "parsedFile": { "status": "loaded", "data": structuredClone(config) },
  });

  expect(loaded.extensions.permissions).toStrictEqual(expected);
  const { extensions } = await declareTestGlobalStates(config);

  expect(readRawPermissions(extensions)).toStrictEqual(expected);
  expect(readGrant(extensions, first, "log::read")).toBeUndefined();

  const previous = GlobalInternals.initialConfig;
  const write = spyOn(fs, "writeTextFile").mockResolvedValue();

  GlobalInternals.initialConfig = loaded;
  try {
    writeGrant(extensions, first, "log::read", false);
    writeGrant(extensions, "hasOwnProperty", "log::read", true);
    // An extension can still insert a ref-shaped value after state initialization.
    const bucket: Record<string, unknown> = extensions.permissions[first];

    bucket["ui::basic"] = { "__v_isRef": true, "value": true };
    await sync();
    expect(write).toHaveBeenCalledTimes(1);
    const saved = JSON.parse(write.mock.calls[0][1]);

    expect(saved.extensions.permissions).toStrictEqual({
      [first]         : { "time::date": true, "log::read": false },
      [second]        : expected[second],
      "hasOwnProperty": { "time::date": false, "log::read": true },
    });
    const reloaded = await getMain({ "parsedFile": { "status": "loaded", "data": saved } });

    expect(reloaded.extensions.permissions).toStrictEqual(saved.extensions.permissions);
    bucket["ui::basic"] = { "__v_isRef": true, "value": false };
    await sync();
    expect(write).toHaveBeenCalledTimes(1);
  } finally {
    write.mockRestore();
    GlobalInternals.initialConfig = previous;
  }
});
