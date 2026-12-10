/// <reference lib="es2021.weakref" />
import type { SafeDocument } from "ark-of-atrahasis";
import { createURLPolicy } from "ark-of-atrahasis/policies";
import {
  FACTORY_TAGS, isAttrKeySafe, PUBLIC_EVENT_CATALOG,
  requireString, validateFactory, VOID_TAGS,
} from "ark-of-atrahasis/validators";

import { buildExtensionURLPolicy } from "../ui-policy.ts";
import { restrictUI } from "../ui-scope.ts";
import type { ToWorker } from "./protocol.ts";
import { failUI } from "./ui-error.ts";
import { listenerOptions, workerEvents } from "./ui-event.ts";
import { bindWrapperMethods, Factories, Methods } from "./ui-methods.ts";
import type { CheckedValues, EventOptions, Factory, Primitive, UIOp } from "./ui-protocol.ts";
import { WorkerRoots } from "./ui-roots.ts";
import { setterValue } from "./ui-setters.ts";
import { workerStyle } from "./ui-style.ts";
import { detach, type Handler, type State, subtreeText, treeMethods } from "./ui-tree.ts";

type Kind = keyof typeof Methods;
const events = new Map<string, string>(Object.entries(PUBLIC_EVENT_CATALOG).map(
  ([method, event]) => [event.type, method],
));
const voidKinds = new Set<Kind>(Object.entries(FACTORY_TAGS)
  .filter(([, tag]) => (VOID_TAGS as readonly string[]).includes(tag))
  .map(([name]) => Factories[name as Factory]));


type Client = {
  flush(): void;
  setInternetScopes(scopes: string[]): void;
  checked(values: CheckedValues, ackSeq: number): void;
  document(interactive: boolean, alias: string): Omit<SafeDocument, "dispose">;
  event(event: Extract<ToWorker, { "kind": "event" }>): unknown;
};

export function createUIClient(send: (ops: UIOp[], seq: number) => void): Client {
  let sequence = 0;
  let nextBatch = 1;
  let ops: UIOp[] = [];
  let urls = createURLPolicy();
  const states = new WeakMap<object, State>;
  const liveListeners = new Map<number, WeakRef<State>>;
  const orphaned = new FinalizationRegistry<number>(id => {
    liveListeners.delete(id);
    queue(["release", id]);
  });
  const roots = new WorkerRoots;
  const prototypes = new Map<Kind, object>;

  function flush(): void {
    if (ops.length > 0) {
      roots.prune();
      const batch = ops;

      ops = [];
      send(batch, nextBatch++);
    }
  }
  function queue(op: UIOp): number {
    if (ops.length === 0) queueMicrotask(flush);
    ops.push(op);

    return nextBatch;
  }
  function state(wrapper: object): State {
    const entry = states.get(wrapper);

    if (entry?.disposed) failUI("NODE_DISPOSED", entry.stylesheet ? "stylesheet" : "node");
    if (!entry) failUI("CROSS_OWNER_NODE", "child");

    return entry;
  }
  function invalidate(root: State): void {
    roots.removed(root);
    detach(root);
    const stack = [root];

    while (stack.length > 0) {
      const node = stack.pop()!;

      orphaned.unregister(node.wrapper);
      roots.forget(node);
      node.disposed = true;
      node.values = node.style = undefined;
      liveListeners.delete(node.id);
      queue(["release", node.id]);
      for (const child of node.children ?? []) stack.push(child);
      node.events?.clear();
      node.parent = node.children = undefined;
    }
  }
  function create(kind: Kind): State {
    const wrapper = Object.freeze(Object.create(prototypes.get(kind)!)) as object;
    const node: State = { "id": ++sequence, wrapper, "stylesheet": kind === "SafeStyleSheet" };

    states.set(wrapper, node);
    orphaned.register(wrapper, node.id, wrapper);

    return node;
  }
  function factory(name: Factory, argument?: Primitive): object {
    validateFactory(name, argument);
    const kind = name === "createList" && argument === "description"
      ? "SafeDescriptionListElement" : Factories[name];
    const node = create(kind);
    const takesArgument = !(name in FACTORY_TAGS) && name !== "createStyle";

    const arguments_ = takesArgument && argument !== undefined ? [argument] : [];

    queue(["create", node.id, name, arguments_]);
    if (name === "createTextNode" && argument) node.values = new Map([["Text", argument]]);
    if ("getValue" in node.wrapper) liveListeners.set(node.id, new WeakRef(node));
    if (name === "createInput") queue(["listen", node.id, "onClick", -1, {}]);
    if (name === "createInput" || name === "createSelect" || name === "createTextarea") {
      queue(["listen", node.id, name === "createSelect" ? "onChange" : "onInput", 0, {}]);
    }

    return node.wrapper;
  }
  function listen(
    wrapper: object, method: string, handler: Handler, options: EventOptions = {},
  ): () => void {
    const node = state(wrapper);
    const id = ++sequence;

    if (typeof handler !== "function") failUI("INVALID_ARGUMENT", "handler");
    const actions = listenerOptions(options);

    state(wrapper);
    (node.events ??= new Map).set(id, handler);
    liveListeners.set(node.id, new WeakRef(node));
    queue(["listen", node.id, method, id, actions]);

    return (): void => {
      if (node.events?.delete(id)) queue(["unlisten", node.id, id]);
    };
  }
  const life = Object.assign(Object.create(null), {
    dispose(this: object) {
      const node = states.get(this);

      if (node && !node.disposed) {
        queue(["dispose", node.id]);
        invalidate(node);
      }
    },
  });

  function detachNode(this: object): void {
    const node = state(this);

    roots.removed(node);
    detach(node);
    queue(["detach", node.id]);
  }
  const base = Object.assign(Object.create(life), {
    "detach": detachNode,
    focus(this: object) {
      state(this);
      failUI("POLICY_DENIED", "focus");
    },
    blur(this: object) {
      queue(["blur", state(this).id]);
    },
    addEventListener(this: object, type: string, handler: Handler, options?: EventOptions) {
      state(this);
      const method = events.get(type);

      if (!method) failUI("UNSUPPORTED_EVENT", "addEventListener");

      return listen(this, method, handler, options);
    },
  });

  for (const method of events.values()) {
    base[method] = function (this: object, handler: Handler, options?: EventOptions): () => void {
      return listen(this, method, handler, options);
    };
  }
  Object.defineProperty(base, "style", {
    get(this: object) {
      return workerStyle(() => state(this), queue);
    },
  });
  const tree = treeMethods(state, wrapper => {
    if (states.get(wrapper)?.stylesheet) failUI("CROSS_OWNER_NODE", "child");

    return state(wrapper);
  }, queue, node => roots.removed(node));
  const container = Object.assign(Object.create(base), tree);

  const special: Partial<Record<Kind, object>> = {
    "SafeContainerElement": container,
    "SafeElement"         : base,
    "SafeTextNode"        : Object.assign(Object.create(life), { "detach": detachNode }),
    "SafeStyleSheet"      : Object.create(life),
  };

  for (const [kind, methods] of Object.entries(Methods)) {
    const proto = special[kind as Kind] ??
      Object.create(voidKinds.has(kind as Kind) ? base : container);

    for (const method of methods.split(" ").filter(Boolean)) {
      const property = method.slice(3);
      const attribute = property === "Data" || property === "Aria";

      proto[method] = function (this: object, ...arguments_: Primitive[]): unknown {
        const node = state(this);

        if (method.startsWith("create")) {
          const name = method === "createItem" ? "createListItem" : method as Factory;

          return factory(name);
        }
        const name = arguments_[0];

        if (attribute && !isAttrKeySafe(name)) failUI("INVALID_ARGUMENT", property.toLowerCase());
        const outputValue = kind === "SafeOutputElement" && property === "Value";
        const key = attribute ? property + "/" + name : (outputValue ? "Text" : property);

        if (method.startsWith("get")) {
          if (key === "Text" && node.children?.length) return subtreeText(node);

          const initial = attribute ? undefined : (property === "Checked" ? false : "");

          return node.values?.get(key) ?? initial;
        }
        const value = setterValue(kind as Kind, property, arguments_[attribute ? 1 : 0], urls);

        queue(["set", node.id, method, attribute ? [name, value] : [value]]);
        if (property === "Text" || outputValue) {
          const children = node.children;

          node.children = undefined;
          for (const child of children ?? []) invalidate(child);
        }
        if (["Text", "Checked", "Value", "Class", "Id", "Data", "Aria", "CSS"].includes(property)) {
          (node.values ??= new Map).set(key, value);
          if (property === "Value") node.valueWriteSeq = nextBatch;
          if (property === "Checked") node.checkedWriteSeq = nextBatch;
        }
      };
    }
    prototypes.set(kind as Kind, proto);
  }
  bindWrapperMethods(new Set([life, ...prototypes.values()]));
  for (const proto of prototypes.values()) harden(proto);

  return {
    flush, ...workerEvents(liveListeners),
    setInternetScopes(scopes): void {
      urls = createURLPolicy(buildExtensionURLPolicy(scopes));
    },
    document(interactive, alias): Omit<SafeDocument, "dispose"> {
      requireString(alias);
      const mount = (): State => roots.mount(alias, () => create("SafeContainerElement"));
      const root = roots.open(alias, mount, () => {
        const node = create("SafeContainerElement");

        (node.values ??= new Map).set("Id", alias);
        queue(["root", node.id, alias]);

        return node;
      });
      const gui = Object.create(null);

      for (const [method, operation] of Object.entries(tree)) {
        gui[method] = (...arguments_: object[]): void => {
          const parent = mount();

          try {
            Reflect.apply(operation, parent.wrapper, arguments_);
          } finally {
            roots.releaseEmpty(parent);
          }
        };
      }
      for (const name of Object.keys(Factories) as Factory[]) {
        gui[name] = (argument?: Primitive): object => factory(name, argument);
      }
      gui.getElement = (id: string): object | null => {
        requireString(id);
        if (!id) return null;
        if (id === alias && root.values?.get("Id") === id && roots.connected(root)) {
          return root.wrapper;
        }

        return roots.getElement(alias, id);
      };

      return restrictUI(gui, interactive) as Omit<SafeDocument, "dispose">;
    },
  };
}
