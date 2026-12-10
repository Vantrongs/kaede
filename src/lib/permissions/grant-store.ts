export type GrantSettings = { "permissions": unknown };

type Dictionary = Record<string, unknown>;
type GrantStore = Record<string, Record<string, boolean>>;

function ownDataValue(object: object, key: string): unknown {
  // A descriptor bypasses Vue's reactive get trap and any accessor supplied by a hook.
  const descriptor = Object.getOwnPropertyDescriptor(object, key);

  return descriptor && "value" in descriptor ? descriptor.value : undefined;
}

function defineOwn(object: object, key: string, value: unknown): void {
  Object.defineProperty(object, key, {
    value,
    "writable"    : true,
    "enumerable"  : true,
    "configurable": true,
  });
}

function isPlainRecord(value: unknown): value is Dictionary {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);

  return prototype === Object.prototype || prototype === null;
}

function isSafeGrantKey(key: string): boolean {
  return !key.startsWith("__v_") && key !== "__proto__" && key !== "__isVue";
}

export function normalizeGrantStore(value: unknown): GrantStore {
  const next: GrantStore = {};

  if (!isPlainRecord(value)) {
    return next;
  }
  for (const key of Object.keys(value)) {
    if (!isSafeGrantKey(key)) {
      continue;
    }
    const rawBucket = ownDataValue(value, key);

    if (!isPlainRecord(rawBucket)) {
      continue;
    }
    const bucket: Record<string, boolean> = {};

    for (const permission of Object.keys(rawBucket)) {
      if (!isSafeGrantKey(permission)) {
        continue;
      }
      const decision = ownDataValue(rawBucket, permission);

      if (typeof decision === "boolean") {
        defineOwn(bucket, permission, decision);
      }
    }
    if (Object.keys(bucket).length > 0) {
      defineOwn(next, key, bucket);
    }
  }

  return next;
}

function isCleanGrantStore(value: unknown): value is GrantStore {
  return isPlainRecord(value) && Object.isExtensible(value) && Object.keys(value).every(key => {
    const bucket = ownDataValue(value, key);

    return isSafeGrantKey(key) && isPlainRecord(bucket) && Object.isExtensible(bucket)
      && Object.keys(bucket).every(permission => (
        isSafeGrantKey(permission) && typeof ownDataValue(bucket, permission) === "boolean"
      ));
  });
}

export function readRawPermissions(settings: GrantSettings): unknown {
  return ownDataValue(settings, "permissions");
}

export function readGrant(
  settings: GrantSettings, key: string, permission: string,
): boolean | undefined {
  if (!isSafeGrantKey(key) || !isSafeGrantKey(permission)) {
    return;
  }
  const store = readRawPermissions(settings);
  const bucket = isPlainRecord(store) ? ownDataValue(store, key) : undefined;
  const decision = isPlainRecord(bucket) ? ownDataValue(bucket, permission) : undefined;

  return typeof decision === "boolean" ? decision : undefined;
}

export function writeGrant(
  settings: GrantSettings, key: string, permission: string, allowed: boolean,
): void {
  if (!isSafeGrantKey(key) || !isSafeGrantKey(permission)) {
    throw new TypeError("Invalid grant key");
  }
  const rawStore = readRawPermissions(settings);
  const clean = isCleanGrantStore(rawStore);

  if (clean) {
    const bucket = ownDataValue(rawStore, key) as Record<string, boolean> | undefined;

    if (bucket && ownDataValue(bucket, permission) === allowed) {
      return;
    }
    // SES freezes inherited names, and Vue shadows some of them on reactive objects.
    if (!(key in Object.prototype) && !(permission in Object.prototype)) {
      const store = settings.permissions as GrantStore;

      if (bucket) {
        store[key][permission] = allowed;
      } else {
        store[key] = { [permission]: allowed };
      }

      return;
    }
  }

  const nextStore = normalizeGrantStore(rawStore);
  const bucket = Object.prototype.hasOwnProperty.call(nextStore, key) ? nextStore[key] : {};

  defineOwn(bucket, permission, allowed);
  defineOwn(nextStore, key, bucket);
  if (!clean) {
    // Vue's set trap inspects ref and raw markers on the previous value.
    delete (settings as Dictionary).permissions;
  }
  settings.permissions = nextStore;
}
