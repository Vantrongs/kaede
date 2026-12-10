import * as fs from "@tauri-apps/plugin-fs";
import { expect, mock, spyOn } from "bun:test";
import { nextTick, watch } from "vue";

import { declareTestGlobalStates } from "@/__mocks__/declare-global-states.ts";
import { getDefaultConfig } from "@/lib/configs/scopes/get-default-config.ts";
import { sync } from "@/lib/configs/sync.ts";
import { lockdownEnvironment } from "@/lib/extensions/sandbox/lockdown-environment.ts";
import { normalizeGrantStore, writeGrant } from "@/lib/permissions/grant-store.ts";

const artifact = `artifact/${"a".repeat(64)}`;
const permissions: Record<string, Record<string, boolean>> = {
  [artifact]      : { "time::date": true },
  "hasOwnProperty": { "constructor": false },
};
const config = await getDefaultConfig();

config.extensions.permissions = permissions;
const { extensions } = await declareTestGlobalStates(config);
const saved = spyOn(fs, "writeTextFile").mockResolvedValue();
const changed = mock();

watch(() => extensions, changed, { "deep": true });
lockdownEnvironment();
expect(normalizeGrantStore(permissions)).toStrictEqual(permissions);

for (const [key, permission] of [
  ["hasOwnProperty", "constructor"],
  [artifact, "hasOwnProperty"],
  ["constructor", "log::read"],
]) {
  writeGrant(extensions, key, permission, true);
  await nextTick();
  expect(changed).toHaveBeenCalledTimes(1);
  changed.mockClear();
}

await sync();
expect(saved).toHaveBeenCalledTimes(1);
expect(JSON.parse(saved.mock.calls[0][1]).extensions.permissions).toStrictEqual({
  [artifact]      : { "time::date": true, "hasOwnProperty": true },
  "hasOwnProperty": { "constructor": true },
  "constructor"   : { "log::read": true },
});
