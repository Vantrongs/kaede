import "../../scripts/setup-component-tests.ts";

import { getEventListeners } from "node:events";

import { mock } from "bun:test";
import { type Component, createRenderer, h, reactive } from "vue";

import { LaunchStatus } from "@/constants/launcher.ts";
import { createDownloadMap } from "@/lib/network/download-map.ts";
import type { LauncherStatusesType } from "@/types/launcher/launch/launch-status.type.ts";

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
  "contextMenuItems": [],
  "selected"        : { "currentInstance": "first", "account": 0 },
  "ui"              : {
    "background": { "blur": null as number | null },
    "widget"    : { "blur": null as number | null }, "text"      : { "font": null },
  },
});

mock.module("@/states/global.ts", () => ({ "globalStates": state }));
type Instance = { "id": string; "instance": { "playTime": number } };

mock.module("@/lib/instances", () => ({
  "default": { "findCurrent": (id: string): Instance => (
    { id, "instance": instances[id] }
  ) },
}));
const instances = reactive<Record<string, { "playTime": number }>>({});

mock.module("@/states/instance.ts", () => ({
  "instanceStates": instances,
}));
mock.module("@/lib/errors", () => ({ "default": { "prettify": String } }));

class Element extends EventTarget {
  parentElement?: Element;
  get ownerDocument(): typeof documentState {
    return documentState;
  }

  children: Array<Element> = [];
  props   : Record<string, unknown> = {};
  text = "";
  classList = { "add": noop, "remove": noop };
  getBoundingClientRect(): { "left": number; "top": number } {
    return { "left": 0, "top": 0 };
  }

  findById(id: string): Element | undefined {
    if (this.props.id === id) return this;
    for (const child of this.children) {
      const match = child.findById(id);

      if (match) return match;
    }
  }

  play = mock(asyncNoop);
  pause = mock(noop);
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

function detach(child: Element): void {
  const parent = child.parentElement;

  if (parent) parent.children.splice(parent.children.indexOf(child), 1);
  child.parentElement = undefined;
}

const renderer = createRenderer<Element, Element>({
  "createElement": () => (new Element), "createText"   : () => (new Element),
  "createComment": () => (new Element),
  insert(child, parent, anchor) {
    detach(child);
    const index = anchor ? parent.children.indexOf(anchor) : parent.children.length;

    parent.children.splice(index, 0, child);
    child.parentElement = parent;
  },
  "remove": detach,
  patchProp(element, key, _, value) {
    element.props[key] = value;
  },
  setText(element, text) {
    element.text = text;
  },
  setElementText(element, text) {
    element.text = text;
  },
  "parentNode" : element => element.parentElement ?? null,
  "nextSibling": element => {
    const siblings = element.parentElement?.children;

    return siblings?.[siblings.indexOf(element) + 1] ?? null;
  },
});

type Mounted<T> = { "bindings": T; "unmount": () => void };
type Setup<T> = (properties: object, context: { "expose": () => void }) => T;

const mounted = new Set<() => void>;
const globalsToRestore = new Map<string, PropertyDescriptor | undefined>;

function overrideGlobals(values: Record<string, unknown>): void {
  for (const name of Object.keys(values)) {
    if (!globalsToRestore.has(name)) {
      globalsToRestore.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    }
  }
  Object.assign(globalThis, values);
}

function trackLayoutListeners(): {
  "events": EventTarget; "observers": Set<object>; "listeners": (type: string) => number;
} {
  const events = new EventTarget;
  const observers = new Set<object>;

  overrideGlobals({
    "HTMLElement"          : Element, "innerWidth"           : 512, "innerHeight"          : 300,
    "addEventListener"     : events.addEventListener.bind(events),
    "removeEventListener"  : events.removeEventListener.bind(events),
    "getComputedStyle"     : () => ({}),
    "requestAnimationFrame": (frame: FrameRequestCallback) => frame(0),
    "ResizeObserver"       : class {
      observe(): void {
        observers.add(this);
      }

      disconnect(): void {
        observers.delete(this);
      }
    },
  });

  return {
    observers, events,
    "listeners": (type: string): number => getEventListeners(events, type).length,
  };
}

function cleanupHarness(): void {
  for (const unmount of mounted) {
    unmount();
  }
  mock.restore();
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
  component: unknown, templateReference: string, provides: Array<[symbol, unknown]> = [],
  parentReference?: string,
): Mounted<T> {
  let bindings: T;
  const app = renderer.createApp({
    setup() {
      bindings = (component as { "setup": Setup<T> }).setup({}, { "expose": () => {} });

      return (): ReturnType<typeof h> => {
        const element = h("div", { "ref": templateReference });

        return parentReference
          ? h("div", { "ref": parentReference }, [h("div", [element])])
          : element;
      };
    },
  });

  const { unmount } = renderApp(app, provides);

  return { "bindings": bindings!, unmount };
}

type Rendered = { "root": Element; "unmount": () => void };
function renderApp(
  app: ReturnType<typeof renderer.createApp>, provides: Array<[symbol, unknown]>,
): Rendered {
  for (const [key, value] of provides) {
    app.provide(key, value);
  }
  function unmount(): void {
    if (mounted.delete(unmount)) {
      app.unmount();
    }
  }
  mounted.add(unmount);
  const root = new Element;

  app.mount(root);

  return { root, unmount };
}

function render(
  component: Component, properties: object = {}, provides: Array<[symbol, unknown]> = [],
): Rendered {
  const app = renderer.createApp({ "render": () => h(component, { ...properties }) });

  return renderApp(app, provides);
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
  authKey, translationsKey, launchKey, startKey, closeKey, instances, mount, render, state,
  documentState, invoke, noop, asyncNoop, overrideGlobals, cleanupHarness, launchStatus,
  trackLayoutListeners,
};
export type { Element, Mounted };
