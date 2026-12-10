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

test("community rows share one confirmation and activation per artifact until enable settles",
  async () => {
    const extension = {
      "id"            : "example", "artifactSha256": "first",
      "metadata"      : { "name": "Example", "type": "unrestricted" },
    };
    const alias = { ...extension, "id": "alias" };
    const other = { ...extension, "artifactSha256": "second" };
    const list = [extension, other].map(({ artifactSha256 }) => ({
      "sha256": artifactSha256, "enabled": false,
    }));
    const decision = Promise.withResolvers<boolean>();
    const confirmEnable = mock<(item: typeof extension) => typeof decision.promise>(
      () => decision.promise,
    );
    const activating = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const setExtensionEnabled = mock(async (
      _extension: typeof extension, enabled: boolean, setting: typeof list[number],
    ) => {
      activating.resolve();
      await release.promise;
      setting.enabled = enabled;
    });

    mock.module("@/extendable/global-object.ts", () => ({
      "GlobalObject": { "libs": { "Extensions": { setExtensionEnabled } } },
    }));
    const extensions = { "enabled": true, "allowUnrestrictedUntrusted": true, list };

    mock.module("@/states/global.ts", () => ({ "globalStates": { extensions } }));
    mock.module("@/states/extension.ts", () => ({
      "extensionStates"       : { "valid": [extension, alias, other], "executed": [] },
      "trustedExtensionHashes": { "value": (new Set<string>) },
    }));
    mock.module("@/lib/extensions/confirm-enable.ts", () => ({ confirmEnable }));
    const { ExtensionsSettingsRows } = await import("@/constants/row-collections.ts");
    const rows = ExtensionsSettingsRows.find(row => row.value.idRoot.endsWith("-unrestricted"))
      ?.value.inner;

    if (!Array.isArray(rows)) throw new Error("Missing unrestricted extension toggles");
    const click = (index: number): void | Promise<void> => rows[index].onClick!(
      new Event("click") as MouseEvent,
    );
    const first = click(0);
    const duplicate = click(0);
    const sameArtifact = click(1);
    const sameId = click(2);

    expect(confirmEnable).not.toHaveBeenCalled();
    list[1].enabled = true;
    decision.resolve(true);
    await activating.promise;
    const duringActivation = click(0);

    release.resolve();
    await Promise.all([first, duplicate, sameArtifact, sameId, duringActivation]);
    expect(confirmEnable.mock.calls).toEqual([[extension], [other]]);
    expect(setExtensionEnabled.mock.calls).toEqual([
      [extension, true, list[0]], [other, true, list[1]],
    ]);
    expect(list[0].enabled).toBe(true);
    await click(0);
    expect(list[0].enabled).toBe(false);
    expect(setExtensionEnabled).toHaveBeenLastCalledWith(extension, false, list[0]);
    expect(confirmEnable).toHaveBeenCalledTimes(2);
  },
);
