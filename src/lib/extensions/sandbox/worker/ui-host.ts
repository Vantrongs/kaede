import type { SafeContainerElement, SafeElement, SafeEvent } from "ark-of-atrahasis";
import { getRealNode } from "ark-of-atrahasis/host";

import type { ExtensionUI } from "../ui-root.ts";
import { InteractiveFactories } from "../ui-scope.ts";
import { FormControls } from "./form-controls.ts";
import type { ToWorker } from "./protocol.ts";
import { Factories } from "./ui-methods.ts";
import type { UIOp } from "./ui-protocol.ts";

type Wrapper = SafeContainerElement & Record<string, (...arguments_: never[]) => unknown>;
type EventType = Parameters<SafeElement["addEventListener"]>[0];
const interactive = new Set<string>(InteractiveFactories);

export class WorkerUIHost {
  private ackSeq = 0;
  private valueHandles = new WeakMap<EventTarget, number>;
  private controls = new FormControls;
  private nodes = new Map<number, Wrapper>;
  private listeners = new Map<number, Map<number, () => void>>;

  constructor(
    private roots: ExtensionUI, private grants: Set<string>,
    private send: (event: Extract<ToWorker, { "kind": "event" | "checked" }>) => void,
  ) {}

  commit(ops: UIOp[], seq: number): void {
    if (!this.grants.has("ui::basic") && !this.grants.has("ui::interactivity")) {
      throw new Error("Missing UI permission");
    }
    for (const op of ops) {
      const [kind, id] = op;

      if (kind === "root") {
        this.nodes.set(id, this.roots.createRoot(op[2]) as Wrapper);
        continue;
      }
      if (kind === "create") {
        const factory = op[2];
        const arguments_ = op[3];

        if (!Object.prototype.hasOwnProperty.call(Factories, factory) ||
          (interactive.has(factory) && !this.grants.has("ui::interactivity"))) {
          throw new Error("Unavailable UI factory");
        }
        const create = this.roots.factoryDocument()[factory];

        const wrapper = Reflect.apply(create, undefined, arguments_) as Wrapper;

        this.nodes.set(id, wrapper);
        const real = getRealNode(this.roots.getDomain(), wrapper);

        if (real && "getValue" in wrapper) this.valueHandles.set(real, id);
        if (real && real.nodeType === 1) this.controls.register(real as Element, id);
        continue;
      }
      if (kind === "appendChild" || kind === "removeChild" ||
        kind === "insertBefore" || kind === "replaceChild") {
        const parent = typeof id === "string" ? this.roots.mount(id) : this.nodes.get(id)!;
        const child = this.nodes.get(op[2])!;

        if (kind === "insertBefore" || kind === "replaceChild") {
          parent[kind](child, this.nodes.get(op[3])!);
        } else {
          parent[kind](child);
        }
        if (kind !== "removeChild") {
          this.controls.inserted(getRealNode(this.roots.getDomain(), child) as Element);
        }
        continue;
      }
      switch (kind) {
        case "set": {
          const node = this.nodes.get(id)!;
          const method = op[2];

          if (!method.startsWith("set") || !Object.prototype.hasOwnProperty.call(node, method)) {
            throw new Error("Invalid UI setter");
          }
          const changesGroup = method === "setName" || method === "setType";
          const element = changesGroup
            ? getRealNode(this.roots.getDomain(), node) as Element : undefined;

          if (element) this.controls.group(element, false);
          node[method](...op[3] as never[]);
          if (element) this.controls.group(element, true);
          if (changesGroup || method === "setChecked") {
            this.controls.changed(element ?? getRealNode(this.roots.getDomain(), node) as Element);
          }
          break;
        }
        case "style": {
          const node = this.nodes.get(id)!;

          if (op[3] === null) node.style.remove(op[2]);
          else node.style.set(op[2], op[3]);
          break;
        }
        case "detach":
        case "blur":
        case "dispose": {
          this.nodes.get(id)![kind]();
          break;
        }
        case "release": {
          this.controls.forget(id);
          for (const cleanup of this.listeners.get(id)?.values() ?? []) {
            cleanup();
          }
          this.listeners.delete(id);
          this.nodes.delete(id);
          break;
        }
        case "unlisten": {
          this.listeners.get(id)?.get(op[2])?.();
          this.listeners.get(id)?.delete(op[2]);
          break;
        }
        case "listen": {
          const node = this.nodes.get(id)!;
          const method = op[2];
          const listener = op[3];
          const options = op[4];

          if (!method.startsWith("on") || !Object.prototype.hasOwnProperty.call(node, method)) {
            throw new Error("Invalid UI listener");
          }
          const element = getRealNode(this.roots.getDomain(), node) as Element;
          const type = method.slice(2).toLowerCase() as EventType;
          let target: number | undefined;
          // Ark snapshots omit node identity. Capture the handle immediately before its listener.
          const identify = (event: Event): void => {
            target = event.target ? this.valueHandles.get(event.target) : undefined;
          };
          const handle = (event: SafeEvent): void => {
            const snapshot = {
              ...event,
              "preventDefault"          : undefined,
              "stopPropagation"         : undefined,
              "stopImmediatePropagation": undefined,
            };
            const changes = ["click", "input", "change"].includes(event.type);
            const checked = changes ? this.controls.checked(element) : undefined;

            this.send({
              "kind": "event", "node": id, "ackSeq": this.ackSeq,
              listener, checked, snapshot, target,
            });
            if (checked && event.type === "click" && listener === -1) {
              // Checkable activation may be rolled back after an ancestor cancels the click.
              setTimeout(() => {
                const values = this.controls.checked(element);

                if (values) this.send({ "kind": "checked", values, "ackSeq": this.ackSeq });
              }, 0);
            }
          };

          element.addEventListener(type, identify);
          let remove: () => void;

          try {
            remove = node.addEventListener(type, handle, options);
          } catch (error) {
            element.removeEventListener(type, identify);
            throw error;
          }
          const cleanup = (): void => {
            element.removeEventListener(type, identify);
            remove();
          };
          let listeners = this.listeners.get(id);

          if (!listeners) {
            listeners = new Map;
            this.listeners.set(id, listeners);
          }
          listeners.set(listener, cleanup);
          break;
        }
      }
    }
    this.ackSeq = seq;
    const values = this.controls.reconcile();

    if (values.length > 0) this.send({ "kind": "checked", values, "ackSeq": seq });
  }

  dispose(): void {
    for (const listeners of this.listeners.values()) {
      for (const cleanup of listeners.values()) {
        cleanup();
      }
    }
    this.listeners.clear();
    this.nodes.clear();
    this.controls = new FormControls;
  }
}
