export type GrantSettings = { "permissions": unknown };

type Dictionary = Record<string, unknown>;

function ownValue(parent: Dictionary, key: string): unknown {
  return Object.prototype.hasOwnProperty.call(parent, key) ? parent[key] : undefined;
}

function ownRecord(parent: Dictionary, key: string): Dictionary | undefined {
  const value = ownValue(parent, key);

  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return;
  }
  const prototype = Object.getPrototypeOf(value);

  if (prototype === Object.prototype || prototype === null) {
    return value as Dictionary;
  }
}

function ensureRecord(parent: Dictionary, key: string): Dictionary {
  const existing = ownRecord(parent, key);

  if (existing) {
    return existing;
  }
  parent[key] = {};

  // Read back through the parent so Vue tracks writes to the new record.
  return parent[key] as Dictionary;
}

export function readGrant(
  settings: GrantSettings, key: string, permission: string,
): boolean | undefined {
  const store = ownRecord(settings, "permissions");
  const bucket = store && ownRecord(store, key);
  const value = bucket && ownValue(bucket, permission);

  return typeof value === "boolean" ? value : undefined;
}

export function writeGrant(
  settings: GrantSettings, key: string, permission: string, allowed: boolean,
): void {
  const store = ensureRecord(settings, "permissions");
  const bucket = ensureRecord(store, key);

  if (ownValue(bucket, permission) !== allowed) {
    bucket[permission] = allowed;
  }
}
