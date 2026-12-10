import type { SafeEvent, SafeStyle, TreeOperations } from "ark-of-atrahasis";

import { failUI } from "./ui-error.ts";
import type { Primitive, UIOp } from "./ui-protocol.ts";

export type Handler = (event: SafeEvent) => void;
export type State = {
  "id"              : number;
  "wrapper"         : object;
  "mount"           : number;
  "parent"?         : State;
  "children"?       : State[];
  "values"?         : Map<string, Primitive>;
  "style"?          : SafeStyle;
  "valueWriteSeq"?  : number;
  "checkedWriteSeq"?: number;
  "events"?         : Map<number, Handler>;
};

export function detach(node: State): void {
  const children = node.parent?.children;

  if (children) {
    children.splice(children.indexOf(node), 1);
  }
  node.parent = undefined;
}
export function move(
  queue: (op: UIOp) => void,
  kind: "appendChild" | "insertBefore" | "replaceChild",
  node: State,
  child: State, reference?: State,
): void {
  if (!("appendChild" in node.wrapper)) throw new TypeError("Invalid tree receiver");
  if (reference && reference.parent !== node) {
    failUI("DOM_OPERATION_FAILED", "Node." + kind);
  }
  if (child === reference) {
    return;
  }
  for (let ancestor: State | undefined = node; ancestor; ancestor = ancestor.parent) {
    if (ancestor === child) {
      failUI("DOM_OPERATION_FAILED", "Node." + kind);
    }
  }
  detach(child);
  const children = node.children ??= [];

  if (kind === "appendChild") {
    children.push(child);
    queue([kind, node.id, child.id]);
  } else {
    children.splice(children.indexOf(reference!), kind === "replaceChild" ? 1 : 0, child);
    queue([kind, node.id, child.id, reference!.id]);
    if (kind === "replaceChild") {
      reference!.parent = undefined;
    }
  }
  child.parent = node;
}

export function subtreeText(node: State): string {
  const stack = [node];
  const text: string[] = [];

  while (stack.length > 0) {
    const current = stack.pop()!;

    text.push(String(current.values?.get("Text") ?? ""));
    const children = current.children ?? [];

    for (let index = children.length - 1; index >= 0; index--) {
      stack.push(children[index]);
    }
  }

  return text.join("");
}

export function findNode(root: State, id: string): object | null {
  const stack = [root];

  while (stack.length > 0) {
    const node = stack.pop()!;

    if (node.values?.get("Id") === id) {
      return node.wrapper;
    }
    const children = node.children ?? [];

    for (let index = children.length - 1; index >= 0; index--) {
      stack.push(children[index]);
    }
  }

  return null;
}

export function treeMethods(
  state: (wrapper: object) => State, queue: (op: UIOp) => void,
): TreeOperations {
  return {
    appendChild(this: object, child: object): void {
      move(queue, "appendChild", state(this), state(child));
    },
    insertBefore(this: object, child: object, reference: object): void {
      move(queue, "insertBefore", state(this), state(child), state(reference));
    },
    replaceChild(this: object, child: object, reference: object): void {
      move(queue, "replaceChild", state(this), state(child), state(reference));
    },
    removeChild(this: object, child: object): void {
      const node = state(child);

      if (node.parent !== state(this)) failUI("DOM_OPERATION_FAILED", "Node.removeChild");
      detach(node);
      queue(["removeChild", state(this).id, node.id]);
    },
  };
}
