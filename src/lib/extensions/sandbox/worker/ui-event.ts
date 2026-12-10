import type { ToWorker } from "./protocol.ts";
import { failUI } from "./ui-error.ts";
import type { CheckedValues, EventOptions } from "./ui-protocol.ts";
import type { State } from "./ui-tree.ts";

type WorkerEvent = Extract<ToWorker, { "kind": "event" }>;

export function workerEvents(liveListeners: Map<number, WeakRef<State>>): {
  checked(values: CheckedValues, ackSeq: number): void;
  event(event: WorkerEvent): unknown;
} {
  function checked(values: CheckedValues, ackSeq: number): void {
    for (const [handle, value] of values) {
      const control = liveListeners.get(handle)?.deref();

      if (control && (control.checkedWriteSeq ?? 0) <= ackSeq) {
        (control.values ??= new Map).set("Checked", value);
      }
    }
  }

  function value(node: State | undefined, snapshot: { "value"?: string }, ackSeq: number): void {
    if (node && typeof snapshot.value === "string" && (node.valueWriteSeq ?? 0) <= ackSeq) {
      (node.values ??= new Map).set("Value", snapshot.value);
    }
  }

  return {
    checked,
    event(event): unknown {
      const node = liveListeners.get(event.node)?.deref();

      if (!node) return;
      if (event.checked) checked(event.checked, event.ackSeq);
      if (event.target !== undefined && event.target !== event.node) {
        value(liveListeners.get(event.target)?.deref(), event.snapshot.target, event.ackSeq);
      }
      value(node, event.snapshot.currentTarget, event.ackSeq);

      return node.events?.get(event.listener)?.(harden({
        ...event.snapshot,
        "preventDefault"          : () => false, "stopPropagation"         : () => false,
        "stopImmediatePropagation": () => false,
      }));
    },
  };
}

export function listenerOptions(options: EventOptions): EventOptions {
  const actions: EventOptions = {};

  try {
    if (!options || typeof options !== "object") failUI("INVALID_ARGUMENT", "listener options");
    for (const key of Reflect.ownKeys(options)) {
      if (key !== "preventDefault" && key !== "stopPropagation" &&
        key !== "stopImmediatePropagation") {
        failUI("INVALID_ARGUMENT", "listener options");
      } else {
        const d = Object.getOwnPropertyDescriptor(options, key)!;

        if (!("value" in d) || (d.value !== undefined && typeof d.value !== "boolean")) {
          failUI("INVALID_ARGUMENT", "listener options");
        }
        if (d.value === true) actions[key] = true;
      }
    }

    return actions;
  } catch {
    failUI("INVALID_ARGUMENT", "listener options");
  }
}
