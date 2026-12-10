import type { DeclarativeListenerOptions, SafeDocument, SafeEvent } from "ark-of-atrahasis";

export type Factory = Extract<keyof SafeDocument, `create${string}`>;
export type Primitive = string | boolean | number;
export type EventOptions = DeclarativeListenerOptions;
export type UIOp =
  | ["root", number, string]
  | ["create", number, Factory, Primitive[]]
  | ["set", number, string, Primitive[]]
  | ["blur" | "detach" | "dispose", number]
  | ["style", number, string, string | null]
  | ["appendChild" | "removeChild", number | string, number]
  | ["insertBefore" | "replaceChild", number | string, number, number]
  | ["release", number]
  | ["listen", number, string, number, EventOptions]
  | ["unlisten", number, number];

export type CheckedValues = Array<[number, boolean]>;
type EventData<E> = E extends SafeEvent
  ? Omit<E, "preventDefault" | "stopPropagation" | "stopImmediatePropagation"> : never;
export type EventSnapshot = EventData<SafeEvent>;
