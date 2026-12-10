import { useQueryClient } from "@tanstack/vue-query";
import { expect, mock, test } from "bun:test";
import { createSSRApp, h } from "vue";
import { renderToString } from "vue/server-renderer";

import { GlobalInternals } from "@/extendable/global-internals.ts";

// Only the page boundary matters here. Run real async components and Vue Query injection.
Bun.plugin({
  "name": "page-query-consumers",
  setup(build) {
    build.onLoad({ "filter": /\.vue$/u }, ({ path }) => ({
      "contents": (/[/\\](?:AddInstance|ExtensionLoader)\.vue$/u).test(path)
        ? `import {useQueryClient} from "@tanstack/vue-query";
           export default {setup(){useQueryClient();return () => "ready"}}`
        : "export default {}",
      "loader": "js",
    }));
  },
});

test("register, override and restore each page before loading its implementation", async () => {
  const { registerComponents } = await import("./register-components.ts");
  const { C, LazyExtensionLoader, __registerComponent, __restoreComponent } =
    await import("@/extendable/component-registry.ts");

  registerComponents();
  for (const name of ["Library", "Settings", "AddInstance", "Profile"]) {
    const original = C[name];
    const replacement = {};

    expect("__asyncLoader" in original).toBe(true);
    __registerComponent(name, replacement);
    expect(C[name]).toBe(replacement);
    expect(__restoreComponent(name)).toBe(true);
    expect(C[name]).toBe(original);
  }

  for (const consumer of [C.AddInstance, LazyExtensionLoader]) {
    const app = createSSRApp({ "render": () => h(consumer) });

    GlobalInternals.appInstance = app;
    expect(await renderToString(app)).toContain("ready");
    expect(app.runWithContext(useQueryClient)).toBeDefined();
  }
});

test("two cold clicks on a community extension confirm Enable once", async () => {
  const entry = { "sha256": "example", "enabled": false };
  const extension = {
    "id"            : "example",
    "artifactSha256": entry.sha256,
    "metadata"      : { "name": "Example", "type": "sandbox" },
  };
  const entered = Promise.withResolvers<void>();
  const decision = Promise.withResolvers<boolean>();
  const confirmEnable = mock(() => {
    entered.resolve();

    return decision.promise;
  });

  const setExtensionEnabled = mock(async (
    _extension: typeof extension, enabled: boolean, setting: typeof entry,
  ) => {
    setting.enabled = enabled;
  });

  mock.module("@/extendable/global-object.ts", () => ({
    "GlobalObject": { "libs": { "Extensions": { setExtensionEnabled } } },
  }));
  mock.module("@/states/global.ts", () => ({
    "globalStates": { "extensions": { "enabled": true, "list": [entry] } },
  }));
  mock.module("@/states/extension.ts", () => ({
    "extensionStates"       : { "valid": [extension], "executed": [] },
    "trustedExtensionHashes": { "value": (new Set<string>) },
  }));
  mock.module("@/lib/extensions/confirm-enable.ts", () => ({ confirmEnable }));
  const { ExtensionsSettingsRows } = await import("@/constants/row-collections.ts");
  const group = ExtensionsSettingsRows.find(row => row.value.idRoot.endsWith("-sandboxed"));
  const rows = group?.value.inner;

  if (!Array.isArray(rows) || !rows[0].onClick) throw new Error("Missing extension toggle");
  const click = (): void | Promise<void> => rows[0].onClick!(new Event("click") as MouseEvent);
  const first = click();
  const second = click();

  expect(confirmEnable).not.toHaveBeenCalled();
  await entered.promise;
  entry.enabled = true;
  decision.resolve(true);
  await Promise.all([first, second]);
  expect(confirmEnable).toHaveBeenCalledTimes(1);
  expect(setExtensionEnabled.mock.calls).toEqual([[extension, true, entry]]);
  expect(entry.enabled).toBe(true);
  await click();
  expect(entry.enabled).toBe(false);
});
