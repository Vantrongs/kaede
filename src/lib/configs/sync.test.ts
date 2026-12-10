import { mockIPC } from "@tauri-apps/api/mocks";
import { expect, mock, test } from "bun:test";
import { nextTick, reactive, watch } from "vue";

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
    expect(requests).toEqual(["plugin:fs|write_text_file"]);
  }));
}

test("watch only persisted log fields", () => withTestWindow(async () => {
  const states = reactive(await getDefaultConfig());
  const changed = mock();
  const stop = watch(() => projectConfig(states), changed, { "deep": true });

  try {
    states.logs.show = !states.logs.show;
    states.logs.mode = "another instance";
    await nextTick();
    expect(changed).not.toHaveBeenCalled();
    const extension = { "level": 1 };

    Object.assign(states.logs, { "extension": extension });
    await nextTick();
    expect(changed).toHaveBeenCalledTimes(1);
    const logs = projectConfig(states).logs;

    expect(Object.getPrototypeOf(logs)).toBeNull();
    expect(logs).toMatchObject({
      extension, "show": false, "mode": "kaede-launcher",
    });
  } finally {
    stop();
  }
}));
