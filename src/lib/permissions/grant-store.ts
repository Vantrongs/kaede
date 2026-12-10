import { toRaw } from "vue";

export type GrantSettings = { "permissions": unknown };

type Dictionary = Record<string, unknown>;

const vueMarkers = ["__v_isRef", "__v_skip", "__v_isReadonly", "__v_isReactive", "__v_raw"];

function hasOwn(parent: Dictionary, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(parent, key);
}

function ownValue(parent: Dictionary, key: string): unknown {
  return hasOwn(parent, key) ? parent[key] : undefined;
}

function isRecord(value: unknown): value is Dictionary {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);

  return prototype === Object.prototype || prototype === null;
}

function replaceValue(parent: Dictionary, key: string, previous: unknown, value: unknown): void {
  // Vue follows ref and raw markers on the old value during assignment.
  if (typeof previous === "object" && previous !== null
    && ("__v_isRef" in previous || "__v_raw" in previous)) {
    delete parent[key];
  }
  parent[key] = value;
}

function ensureRecord(
  parent: Dictionary, key: string, keep: (value: unknown) => boolean,
): Dictionary {
  const existing = ownValue(toRaw(parent), key);

  if (!isRecord(existing) || vueMarkers.some(marker => hasOwn(existing, marker))) {
    const entries = typeof existing === "object" && existing !== null && !Array.isArray(existing)
      ? Object.entries(existing).filter(([name, value]) => !name.startsWith("__v_") && keep(value))
      : [];

    replaceValue(parent, key, existing, Object.fromEntries(entries));
  }

  // Read back through the parent so Vue tracks writes to the new record.
  return parent[key] as Dictionary;
}

export function readGrant(
  settings: GrantSettings, key: string, permission: string,
): boolean | undefined {
  // Only unwrap settings. Stored JSON may itself contain a misleading __v_raw.
  const store = ownValue(toRaw(settings), "permissions");
  const bucket = isRecord(store) && ownValue(store, key);
  const value = isRecord(bucket) ? ownValue(bucket, permission) : undefined;

  return typeof value === "boolean" ? value : undefined;
}

export function writeGrant(
  settings: GrantSettings, key: string, permission: string, allowed: boolean,
): void {
  const store = ensureRecord(settings, "permissions", isRecord);
  const bucket = ensureRecord(store, key, value => typeof value === "boolean");
  const previous = ownValue(toRaw(bucket), permission);

  if (previous !== allowed) {
    replaceValue(bucket, permission, previous, allowed);
  }
}
