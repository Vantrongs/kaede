import { expect, mock, test } from "bun:test";
import { nextTick, reactive, toRaw, watch } from "vue";

import { declareTestGlobalStates } from "@/__mocks__/declare-global-states.ts";

import { grantStaticPermissions } from "./grant-static-permissions.ts";
import { type GrantSettings, normalizeGrantStore, readGrant, writeGrant } from "./grant-store.ts";
import { PermissionService } from "./request-permissions.ts";

const firstHash = "a".repeat(64);
const secondHash = "b".repeat(64);
const key = `artifact/${firstHash}`;

for (const corrupt of [null, [], "bad"]) {
  test(`saves prompt answers with corrupt permissions (${JSON.stringify(corrupt)})`, async () => {
    const other = { "other": { "log::read": true } };

    for (const permissions of [corrupt, { ...other, [key]: corrupt }]) {
      const settings = { permissions };
      const service = new PermissionService(settings);
      const request = service.request(["log::read"], "plugin", firstHash);

      await Promise.resolve();
      expect(service.answer(service.prompt.value!.id, false)).toBe(true);
      expect(await request).toEqual([false]);
      expect(JSON.stringify(settings.permissions)).toBe(JSON.stringify({
        ...(permissions === corrupt ? {} : other),
        [key]: { "log::read": false },
      }));
    }
  });

  test(`repairs corrupt permissions for static grants (${JSON.stringify(corrupt)})`, async () => {
    const { extensions }: { "extensions": GrantSettings } = await declareTestGlobalStates();

    for (const permissions of [corrupt, { [key]: corrupt }]) {
      extensions.permissions = permissions;
      const needsHarden = typeof harden === "undefined";

      try {
        if (needsHarden) {
          Object.assign(globalThis, { "harden": Object.freeze });
        }
        grantStaticPermissions({
          "id": "plugin", "artifactSha256": firstHash, "permissions": ["time::date"],
        });
        expect(JSON.stringify(extensions.permissions)).toBe(JSON.stringify({
          [key]: { "time::date": true },
        }));
      } finally {
        if (needsHarden) {
          Reflect.deleteProperty(globalThis, "harden");
        }
      }
    }
  });
}

test("inherited artifact buckets and permission decisions never authorize a request", async () => {
  const inherited = { "time::date": true };

  for (const store of [Object.create({ [key]: inherited }), { [key]: Object.create(inherited) }]) {
    const service = new PermissionService({ "permissions": store });
    const request = service.request(["time::date"], "plugin", firstHash);

    await Promise.resolve();
    expect(service.prompt.value?.permission).toBe("time::date");
    expect(service.answer(service.prompt.value!.id, false)).toBe(true);
    expect(await request).toEqual([false]);
    expect(inherited["time::date"]).toBe(true);
  }
});

test("an unchanged static decision skips unrelated historical buckets", () => {
  const historical = new Proxy({}, {
    ownKeys(): never {
      throw new Error("Unrelated bucket traversed");
    },
  });
  const settings = reactive({ "permissions": { historical, [key]: { "time::date": true } } });

  writeGrant(settings, key, "time::date", true);
  expect(readGrant(settings, key, "time::date")).toBe(true);
});

test("the first prompt answer repairs sibling grants and fires the deep watcher", async () => {
  const sibling = `artifact/${secondHash}`;
  const settings = reactive({
    "permissions": {
      [key]    : { "log::read": { "__v_isRef": true, "value": true } },
      [sibling]: { "__v_isRef": true, "time::date": true, "log::read": false },
      "other"  : { "__v_skip": true, "log::read": true },
    },
  });
  const saved = mock();
  const stop = watch(() => settings, saved, { "deep": true });

  try {
    expect(readGrant(settings, key, "log::read")).toBeUndefined();
    const service = new PermissionService(settings);
    const request = service.request(["log::read"], "plugin", firstHash);

    await Promise.resolve();
    expect(service.answer(service.prompt.value!.id, false)).toBe(true);
    expect(await request).toEqual([false]);
    await nextTick();
    const serialized = JSON.stringify(settings);

    expect(JSON.parse(serialized)).toStrictEqual({
      "permissions": {
        [key]    : { "log::read": false },
        [sibling]: { "time::date": true, "log::read": false },
        "other"  : { "log::read": true },
      },
    });
    expect(saved).toHaveBeenCalledTimes(1);
  } finally {
    stop();
  }
});

test("grant reads ignore a raw marker on settings and accessors inside the store", () => {
  const settings = {
    "__v_raw"    : { "permissions": { [key]: { "log::read": true } } },
    "permissions": {},
  };

  expect(readGrant(settings, key, "log::read")).toBeUndefined();
  const accessor = {
    get "log::read"(): boolean {
      throw new Error("grant getter invoked");
    },
    "time::date": false,
  };
  const store = { [key]: accessor };

  expect(readGrant({ "permissions": store }, key, "log::read")).toBeUndefined();
  expect(normalizeGrantStore(store)).toStrictEqual({ [key]: { "time::date": false } });
});

test("reserved keys cannot read or write grants", () => {
  for (const reserved of ["__proto__", "__v_future", "__isVue"]) {
    const settings = {
      "permissions": { [reserved]: { "log::read": true }, [key]: { [reserved]: true } },
    };

    expect(readGrant(settings, reserved, "log::read")).toBeUndefined();
    expect(readGrant(settings, key, reserved)).toBeUndefined();
    expect(() => writeGrant(settings, reserved, "log::read", true)).toThrow(TypeError);
    expect(() => writeGrant(settings, key, reserved, true)).toThrow(TypeError);
  }
});

for (const level of ["store", "bucket"]) {
  test.each([
    { "__v_isRef": true, "__v_isReadonly": true, "value": {} },
    { "__v_skip": true },
    { "__v_isReadonly": true },
    { "__v_isReactive": true },
    { "__v_raw": { [key]: { "log::read": true }, "log::read": true } },
  ])(`repairs a marked ${level} and persists sibling grants (%j)`, async marker => {
    const sibling = { "valid-perm": true };
    const permissions: Record<string, unknown> = level === "store"
      ? { ...marker, [key]: sibling, "junk": 7 }
      : { [key]: { ...marker, ...sibling, "junk": 7 } };
    const settings = reactive({ permissions });
    const saved = mock();
    const stop = watch(() => settings, saved, { "deep": true });

    try {
      expect(readGrant(settings, key, "log::read")).toBeUndefined();
      writeGrant(settings, key, "log::read", false);
      await nextTick();
      const store = toRaw(settings).permissions;

      expect(store[key]).toEqual({ ...sibling, "log::read": false });
      expect(Object.keys(store).some(name => name.startsWith("__v_"))).toBe(false);
      expect(store).not.toHaveProperty("junk");
      expect(saved).toHaveBeenCalledTimes(1);
    } finally {
      stop();
    }
  });
}

test("queued batches keep their inputs, cooldowns and grant identities", async () => {
  let now = 0;
  const store: Record<string, Record<string, boolean>> = { "plugin": { "log::read": true } };
  const service = new PermissionService({ "permissions": store }, () => now);
  const first = service.request(["log::read", "time::date"], "plugin", firstHash);
  const queued = ["log::read"];
  const second = service.request(queued, "plugin", secondHash);

  queued[0] = "ui::basic";
  await Promise.resolve();
  const read = service.prompt.value!;

  now = 4999;
  expect(service.answer(read.id, true)).toBe(false);
  now++;
  expect(service.answer(read.id, true)).toBe(true);
  await Promise.resolve();
  const date = service.prompt.value!;

  expect(date.permission).toBe("time::date");
  expect(service.answer(read.id, false)).toBe(false);
  now += 4999;
  expect(service.answer(date.id, true)).toBe(false);
  now++;
  expect(service.answer(date.id, true)).toBe(true);
  expect(await first).toEqual(["log::read", "time::date"]);
  await Promise.resolve();
  const next = service.prompt.value!;

  expect(next.permission).toBe("log::read");
  expect(service.answer(next.id, false)).toBe(true);
  expect(await second).toEqual([false]);
  expect(store).toEqual({
    "plugin"                  : { "log::read": true },
    [`artifact/${firstHash}`] : { "log::read": true, "time::date": true },
    [`artifact/${secondHash}`]: { "log::read": false },
  });
});

test("disposal rejects active and queued requests without saving grants", async () => {
  const store = {};
  const service = new PermissionService({ "permissions": store });
  const results = Promise.allSettled([firstHash, secondHash].map(hash => (
    service.request(["time::date"], "plugin", hash)
  )));

  await Promise.resolve();
  const id = service.prompt.value!.id;

  service.dispose();
  const settled = await results;

  expect(settled.map(result => result.status)).toEqual(["rejected", "rejected"]);
  expect(service.answer(id, true)).toBe(false);
  expect(store).toEqual({});
});

test("invalid batches reject before any prompt or write", async () => {
  const store = {};
  const service = new PermissionService({ "permissions": store });

  for (const invalid of ["internet::http-get::tauri://localhost", "log::write::extra"]) {
    await expect(service.request(["time::date", invalid], "plugin", firstHash)).rejects.toThrow();
    expect(service.prompt.value).toBeUndefined();
    expect(store).toEqual({});
  }
});

test("JS callers must supply an artifact digest", async () => {
  const store = {};
  const service = new PermissionService({ "permissions": store });

  // @ts-expect-error Simulate a caller still using the old two-argument API.
  await expect(service.request(["log::read"], "plugin")).rejects.toThrow("SHA-256");
  expect(service.prompt.value).toBeUndefined();
  expect(store).toEqual({});
});

test("closing one sandbox withdraws its prompt and leaves other sandboxes queued", async () => {
  const service = new PermissionService({ "permissions": {} });
  const controller = new AbortController;
  const first = service.request(["log::read"], "first", firstHash, controller.signal);
  const next = service.request(["ui::basic"], "second", secondHash);

  await Promise.resolve();
  expect(service.prompt.value?.extension).toBe("first");
  controller.abort(new Error("Worker disposed"));
  await expect(first).rejects.toThrow("Worker disposed");
  expect(service.prompt.value?.extension).toBe("second");
  service.answer(service.prompt.value!.id, false);
  expect(await next).toEqual([false]);
});
