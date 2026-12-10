import type { SafeContainerElement, SafeDocument, SafeElement, SafeEvent } from "ark-of-atrahasis";
import { getRealNode } from "ark-of-atrahasis/host";

import type { ExtensionUI } from "../ui-root.ts";
import { InteractiveFactories } from "../ui-scope.ts";
import { FormControls } from "./form-controls.ts";
import type { ToWorker } from "./protocol.ts";
import { Factories } from "./ui-methods.ts";
import type { UIOp } from "./ui-protocol.ts";

type Wrapper = SafeContainerElement & Record<string, (...arguments_: never[]) => unknown>;
const interactive = new Set<string>(InteractiveFactories);

export class WorkerUIHost {
  private ackSeq = 0;
  private controls = new FormControls;
  private nodes = new Map<number, Wrapper>;
  private listeners = new Map<number, Map<number, () => void>>;
  private mounts = new Map<number, SafeDocument>;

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
        const gui = this.roots.document(op[2]);

        this.mounts.set(op[3], gui);
        this.nodes.set(id, gui.getElement(op[2]) as Wrapper);
        continue;
      }
      if (kind === "create") {
        const factory = op[3];
        const arguments_ = op[4];

        if (!Object.prototype.hasOwnProperty.call(Factories, factory) ||
          (interactive.has(factory) && !this.grants.has("ui::interactivity"))) {
          throw new Error("Unavailable UI factory");
        }
        const create = this.mounts.get(op[2])![factory] as (...arguments__: never[]) => unknown;

        const wrapper = create(...arguments_ as never[]) as Wrapper;

        this.nodes.set(id, wrapper);
        const real = getRealNode(this.roots.getDomain(), wrapper);

        if (real && real.nodeType === 1) this.controls.register(real as Element, id);
        continue;
      }
      const node = this.nodes.get(id)!;

      switch (kind) {
        case "set": {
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
          if (op[3] === null) node.style.remove(op[2]);
          else node.style.set(op[2], op[3]);
          break;
        }
        case "appendChild":
        case "removeChild": {
          const child = this.nodes.get(op[2])!;

          (this.mounts.get(id) ?? node)[kind](child);
          if (kind === "appendChild") {
            this.controls.inserted(getRealNode(this.roots.getDomain(), child) as Element);
          }
          break;
        }
        case "replaceChild":
        case "insertBefore": {
          const child = this.nodes.get(op[2])!;

          (this.mounts.get(id) ?? node)[kind](child, this.nodes.get(op[3])!);
          this.controls.inserted(getRealNode(this.roots.getDomain(), child) as Element);
          break;
        }
        case "detach":
        case "blur":
        case "dispose": {
          node[kind]();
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
          const method = op[2];
          const listener = op[3];
          const options = op[4];

          if (!method.startsWith("on") || !Object.prototype.hasOwnProperty.call(node, method)) {
            throw new Error("Invalid UI listener");
          }
          const element = getRealNode(this.roots.getDomain(), node) as Element;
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
              "kind": "event", "node": id, "ackSeq": this.ackSeq, listener, checked, snapshot,
            });
            if (checked && event.type === "click" && listener === -1) {
              // Checkable activation may be rolled back after an ancestor cancels the click.
              setTimeout(() => {
                const values = this.controls.checked(element);

                if (values) this.send({ "kind": "checked", values, "ackSeq": this.ackSeq });
              }, 0);
            }
          };
          const cleanup = node.addEventListener(
            method.slice(2).toLowerCase() as Parameters<SafeElement["addEventListener"]>[0],
            handle,
            options,
          );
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
    this.mounts.clear();
  }
}
