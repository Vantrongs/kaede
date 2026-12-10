import { expect, mock, test } from "bun:test";

import { PermissionService } from "./request-permissions.ts";

const firstHash = "a".repeat(64);
const secondHash = "b".repeat(64);
const key = `artifact/${firstHash}`;

const extensions = { "permissions": {} as unknown };

mock.module("@/states/global.ts", () => ({ "globalStates": { extensions } }));
const { grantStaticPermissions } = await import("./grant-static-permissions.ts");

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

  test(`persists static grants despite corrupt permissions (${JSON.stringify(corrupt)})`, () => {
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
