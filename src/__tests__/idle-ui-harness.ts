import { jest, mock } from "bun:test";
import { BaseTransition, compile, createRenderer, h, reactive, type RenderFunction } from "vue";
import { compileScript, parse } from "vue/compiler-sfc";

import { LaunchStatus } from "@/constants/launcher.ts";
import { createDownloadMap } from "@/lib/network/download-map.ts";
import type { LauncherStatusesType } from "@/types/launcher/launch/launch-status.type.ts";

Bun.plugin({
  "name": "vue-component-setup",
  setup(build) {
    build.onLoad({ "filter": /\.vue$/ }, async ({ path }) => {
      const { descriptor } = parse(await Bun.file(path).text(), { "filename": path });

      return { "contents": compileScript(descriptor, { "id": path }).content, "loader": "ts" };
    });
  },
});

const noop = (): void => {};
const asyncNoop = async (): Promise<void> => {};

const authKey = Symbol();
const launchKey = Symbol();
const translationsKey = Symbol();
const startKey = Symbol();
const closeKey = Symbol();

mock.module("@/constants/application.ts", () => ({
  "LaunchInstanceContextKey"        : startKey, "CloseInstanceContextKey"         : closeKey,
  "LaunchInstanceStatusesContextKey": Symbol(),
  "AuthStatesContextKey"            : authKey, "LaunchStatesContextKey"          : launchKey,
  "TranslationsContextKey"          : translationsKey, "CustomFontFamily"                : "test",
}));
const state = reactive({
  "selected": { "currentInstance": "first", "account": 0 },
  "ui"      : {
    "background": {
      "blur": null as number | null, "isVideo": false, "image": "", "key": "",
    },
    "widget": { "blur": null as number | null }, "text": { "font": null },
  },
});

mock.module("@/states/global.ts", () => ({ "globalStates": state }));
mock.module("@/lib/instances", () => ({
  "default": {
    "findCurrent": (id: string): { "id": string; "instance": { "playTime": number } } => ({
      id, "instance": instances[id],
    }),
  },
}));
const instances = reactive<Record<string, { "playTime": number }>>({});

mock.module("@/states/instance.ts", () => ({
  "instanceStates": instances,
}));
mock.module("@/lib/development-mode/load-eruda.ts", () => ({ "loadEruda": asyncNoop }));
mock.module("@/lib/errors", () => ({ "default": { "prettify": String } }));

class Element extends EventTarget {
  parentElement?: Element;
  src?          : string;
  id = "";
  play = mock(asyncNoop);
  pause = mock(noop);

  removeAttribute(name: string): void {
    if (name === "id") {
      this.id = "";
    }
  }
}
const documentState = Object.assign((new EventTarget), {
  "body"          : { "style": { "cursor": "" } },
  "hidden"        : false, "getElementById": (): null => null,
});

Object.assign(globalThis, {
  Element,
  "window"        : globalThis,
  "document"      : documentState,
  "ResizeObserver": class {
    observe(): void {}
    disconnect(): void {}
  },
});

const setElementText = mock<(element: Element, text: string) => void>(noop);

// Run component lifecycles without a browser or WebGL device.
const renderer = createRenderer<Element, Element>({
  "createElement": () => (new Element), "createText"   : () => (new Element),
  "createComment": () => (new Element), "insert"       : (child, parent) => {
    child.parentElement = parent;
  }, "remove"   : () => {},
  "patchProp": (element, key, _, value) => {
    if (key === "src" || key === "id") {
      element[key] = value;
    }
  },
  "setText"    : noop, setElementText,
  "parentNode" : node => node.parentElement ?? null, "nextSibling": () => null,
});

type Mounted<T> = { "bindings": T; "unmount": () => void };
type Setup<T> = (properties: object, context: { "expose": () => void }) => T;

const mounted = new Set<() => void>;
const globalsToRestore = new Map<string, PropertyDescriptor | undefined>;

function setHidden(hidden: boolean): void {
  documentState.hidden = hidden;
  documentState.dispatchEvent(new Event("visibilitychange"));
}

function overrideGlobals(values: Record<string, unknown>): void {
  for (const name of Object.keys(values)) {
    if (!globalsToRestore.has(name)) {
      globalsToRestore.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    }
  }
  Object.assign(globalThis, values);
}

function cleanupHarness(): void {
  for (const unmount of mounted) {
    unmount();
  }
  setElementText.mockClear();
  mock.restore();
  jest.useRealTimers();
  for (const [name, descriptor] of globalsToRestore) {
    if (descriptor) {
      Object.defineProperty(globalThis, name, descriptor);
    } else {
      Reflect.deleteProperty(globalThis, name);
    }
  }
  globalsToRestore.clear();
}

function mount<T>(
  component: unknown, templateReference: string | RenderFunction,
  provides: Array<[symbol, unknown]> = [],
  parentReference?: string,
): Mounted<T> {
  let bindings: T;
  const app = renderer.createApp({
    "components": { "Transition": BaseTransition, "Image": noop, "MaterialRipple": noop },
    "render"    : typeof templateReference === "function" ? templateReference : undefined,
    setup() {
      bindings = (component as { "setup": Setup<T> }).setup({}, { "expose": () => {} });

      if (typeof templateReference === "function") {
        return { ...bindings };
      }

      return (): ReturnType<typeof h> => {
        const element = h("div", { "ref": templateReference });

        return parentReference
          ? h("div", { "ref": parentReference }, [h("div", [element])])
          : element;
      };
    },
  });

  for (const [key, value] of provides) {
    app.provide(key, value);
  }
  function unmount(): void {
    if (mounted.delete(unmount)) {
      app.unmount();
    }
  }
  mounted.add(unmount);
  app.mount((new Element));

  return { "bindings": bindings!, unmount };
}

async function renderTemplate(url: string): Promise<RenderFunction> {
  const { descriptor } = parse(await Bun.file(new URL(url)).text());

  // Use Vue's base transition in the test renderer, which has no DOM CSS transitions.
  return compile(descriptor.template!.content, {
    "isBuiltInComponent": () => void 0,
    "onError"           : error => {
      throw error;
    },
  });
}

function launchStatus(instanceId: string): LauncherStatusesType {
  const current = createDownloadMap();

  return {
    instanceId, "launching": 1, "current"  : LaunchStatus.General.Starting,
    "downloads": { current, "success": 0, "failed": 0, "total": 0 },
  };
}

const invoke = mock(async (command: string, arguments_?: unknown): Promise<unknown> => {
  throw new Error(`Unexpected invocation: ${command} ${JSON.stringify(arguments_)}`);
});

mock.module("@tauri-apps/api/core", () => ({ invoke, "Channel": class {} }));

export {
  authKey, translationsKey, launchKey, startKey, closeKey, instances, mount, state,
  documentState, invoke, noop, renderTemplate, asyncNoop, overrideGlobals, cleanupHarness,
  launchStatus, setElementText, setHidden,
};
export type { Element, Mounted };
