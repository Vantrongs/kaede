import { QueryClient, VueQueryPlugin } from "@tanstack/vue-query";
import * as VueUse from "@vueuse/core";
import { expect, spyOn, test } from "bun:test";
import createDOMPurify from "dompurify";
import * as marked from "marked";

import { GlobalObject } from "@/extendable/global-object.ts";
import Modrinth from "@/lib/modrinth";

import { releases } from "./modpack-fixtures.ts";
import { mountComponent, pressEnter } from "./mount-component.ts";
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

    const fetching = Promise.withResolvers<void>();

    using fetch = body
      ? spyOn(Modrinth, "getProjectBody").mockRejectedValueOnce(error)
        .mockReturnValueOnce(fetching.promise.then(() => "## Pack"))
        .mockRejectedValueOnce(error)
        .mockResolvedValueOnce("")
        .mockRejectedValue(error)
      : spyOn(Modrinth, "fetchVersion").mockRejectedValueOnce(error)
        .mockReturnValueOnce(fetching.promise.then(() => releases))
        .mockRejectedValueOnce(error)
        .mockResolvedValueOnce([])
        .mockRejectedValue(error);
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
    const panel = view.root.querySelector<HTMLElement>("#pack")!;
    const document = view.root.ownerDocument;

    retry!.focus();
    pressEnter(view);
    await Bun.sleep(0);
    expect(view.root.querySelector("#pack-pending")).not.toBeNull();
    expect(panel.contains(document.activeElement)).toBe(true);
    fetching.resolve();
    await Bun.sleep(0);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(view.root.querySelector("#pack-error")).toBeNull();
    const result = view.root.querySelector(body ? "#pack-parsed-body" : "#pack-id-0-name");

    expect(result?.textContent?.trim()).toBe(body ? "Pack" : releases[0].name);
    expect(document.activeElement?.id).toBe(body ? "pack" : "pack-id-0");

    await client.invalidateQueries();
    const refreshRetry = panel.querySelector<HTMLButtonElement>("#pack-retry")!;

    expect(refreshRetry?.textContent).toBe("Retry");
    refreshRetry.focus();
    pressEnter(view);
    await Bun.sleep(0);
    expect(panel.querySelector("#pack-pending")).toBeNull();
    expect(panel.querySelector("#pack-error")).toBeNull();
    expect(panel.querySelector(body ? "#pack-parsed-body" : "#pack-empty")).not.toBeNull();
    expect(panel.contains(document.activeElement)).toBe(true);
    await client.invalidateQueries();
    const finalRetry = panel.querySelector<HTMLButtonElement>("#pack-retry");

    expect(finalRetry?.textContent).toBe("Retry");
    finalRetry!.focus();
    pressEnter(view);
    await Bun.sleep(0);
    expect(document.activeElement?.id).toBe("pack-retry");
    client.clear();
  });
}
