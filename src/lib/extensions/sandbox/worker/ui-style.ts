import type { SafeStyle } from "ark-of-atrahasis";
import { createStylePolicy } from "ark-of-atrahasis/policies";
import { canonicalizeStyleProperty, validStyle } from "ark-of-atrahasis/validators";

import type { UIOp } from "./ui-protocol.ts";
import type { State } from "./ui-tree.ts";

const stylePolicy = createStylePolicy();

export function workerStyle(active: () => State, queue: (op: UIOp) => void): SafeStyle {
  const node = active();

  if (node.style) return node.style;
  const values: Record<string, string> = Object.create(null);

  // The Worker mirrors accepted declarations. The host CSS parser decides their serialization.
  return node.style = harden({
    "get": (property: string) => {
      active();
      const key = canonicalizeStyleProperty(property);

      return key && stylePolicy.allows(key) ? values[key] ?? "" : undefined;
    },
    "set": (property: string, value: string) => {
      active();
      const key = canonicalizeStyleProperty(property);

      if (!key || !stylePolicy.allows(key) || !validStyle(key, value)) return false;
      values[key] = value;
      queue(["style", node.id, key, value]);

      return true;
    },
    "remove": (property: string) => {
      active();
      const key = canonicalizeStyleProperty(property);

      if (!key || !stylePolicy.allows(key)) return false;
      delete values[key];
      queue(["style", node.id, key, null]);

      return true;
    },
  });
}
