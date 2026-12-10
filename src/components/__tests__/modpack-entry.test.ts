import { QueryClient, VueQueryPlugin } from "@tanstack/vue-query";
import * as VueUse from "@vueuse/core";
import { expect, spyOn, test } from "bun:test";
import createDOMPurify from "dompurify";
import * as marked from "marked";

import { GlobalObject } from "@/extendable/global-object.ts";
import Modrinth from "@/lib/modrinth";

import { releases } from "./modpack-fixtures.ts";
import { mountComponent } from "./mount-component.ts";
import { useUiState } from "./ui-state.ts";

useUiState();

test("the import toggle and an outside click each dismiss the release selector", async () => {
  using fetch = spyOn(Modrinth, "fetchVersion").mockResolvedValue([]);
  const client = new QueryClient;

  using cleanup = new DisposableStack;
  using view = await mountComponent("add-instance/modrinth/ModpackEntry", {
    "idRoot": "pack",
    "entry" : { "project_id": "project", "icon_url": null, "downloads": 0, "follows": 0 },
  }, (app, document) => {
    app.use(VueQueryPlugin, { "queryClient": client });
    const browser = document.defaultView!;

    // VueUse captures its default window before the component's test document exists.
    const outside = new Proxy(VueUse.onClickOutside, {
      apply(listener, receiver, [target, handler, options]): unknown {
        return Reflect.apply(listener, receiver, [
          target, handler, { ...options, "window": browser },
        ]);
      },
    });

    cleanup.use(spyOn(VueUse, "onClickOutside").mockImplementation(outside));
    Object.assign(window, { "getComputedStyle": browser.getComputedStyle.bind(browser) });
    for (const [key, value] of Object.entries({
      "Element": browser.Element, "requestAnimationFrame": queueMicrotask,
    })) {
      const previous = Object.getOwnPropertyDescriptor(globalThis, key);

      Object.defineProperty(globalThis, key, { "configurable": true, value });
      cleanup.defer(() => {
        if (previous) Object.defineProperty(globalThis, key, previous);
        else Reflect.deleteProperty(globalThis, key);
      });
    }
  }, ["add-instance/modrinth/ModpackVersionSelector"]);
  const toggle = view.root.querySelector<HTMLButtonElement>("#pack-import-button")!;
  const isOpen = (): boolean => !!view.root.querySelector("#pack-version-selector");
  const click = async (target: HTMLElement): Promise<void> => {
    target.dispatchEvent(new view.browser.PointerEvent("pointerdown", {
      "bubbles": true, "buttons": 1,
    }) as unknown as Event);
    target.dispatchEvent(new view.browser.MouseEvent("click", {
      "bubbles": true, "detail": 1,
    }) as unknown as Event);
    await Bun.sleep(0);
  };

  await click(toggle);
  expect(isOpen()).toBe(true);
  await click(toggle);
  expect(isOpen()).toBe(false);
  await click(toggle);
  expect(isOpen()).toBe(true);
  await click(view.root.ownerDocument.body);
  expect(isOpen()).toBe(false);
  expect(fetch).toHaveBeenCalled();
  client.clear();
});

for (const body of [false, true]) {
  const component = body ? "ModpackBody" : "ModpackVersionSelector";

  test(component + " explains query failure and loads the result on retry", async () => {
    const error = { "message": "Service unavailable", "status": 503 };
    const client = new QueryClient({ "defaultOptions": { "queries": { "retry": false } } });

    using fetch = body
      ? spyOn(Modrinth, "getProjectBody").mockRejectedValueOnce(error)
        .mockResolvedValue("## Pack")
      : spyOn(Modrinth, "fetchVersion").mockRejectedValueOnce(error)
        .mockResolvedValue(releases);
    using cleanup = new DisposableStack;
    using view = await mountComponent("add-instance/modrinth/" + component, {
      "idRoot": "pack", "projectId": "project", "projectIcon": null, "close": () => {},
    }, (app, document) => {
      app.use(VueQueryPlugin, { "queryClient": client });
      if (body) {
        const previous = GlobalObject.packages;

        GlobalObject.packages = { marked, "purify": createDOMPurify(document.defaultView!) };
        cleanup.defer(() => {
          GlobalObject.packages = previous;
        });
      }
    });
    await Bun.sleep(0);
    const failure = view.root.querySelector("#pack-error");
    const retry = view.root.querySelector<HTMLButtonElement>("#pack-retry");

    expect(failure?.textContent).toContain(error.message);
    expect(failure?.textContent).not.toContain("\"status\"");
    expect(retry?.textContent).toBe("Retry");
    retry!.click();
    await Bun.sleep(0);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(view.root.querySelector("#pack-error")).toBeNull();
    const result = view.root.querySelector(body ? "#pack-parsed-body" : "#pack-id-0-name");

    expect(result?.textContent?.trim()).toBe(body ? "Pack" : releases[0].name);
    client.clear();
  });
}
