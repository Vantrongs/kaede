import * as dialog from "@tauri-apps/plugin-dialog";
import * as fs from "@tauri-apps/plugin-fs";
import { expect, spyOn, test } from "bun:test";
import { shallowRef } from "vue";

import Configs from "@/lib/configs";
import * as reads from "@/lib/configs/scopes/get-accounts.ts";
import type { AccountType } from "@/types/configs/account.type.ts";

import * as chain from "./complete-authentication-chain.ts";
import { ensureFreshAccount } from "./ensure-fresh-account.ts";
import * as tokens from "./request-microsoft-tokens.ts";
import { resolveAccountAtIndex } from "./resolve-launch-account.ts";

function profile(uuid: string): AccountType {
  return {
    "profile": { uuid, "type": "offline", "name": "old" },
    "msa"    : null,
    "skin"   : { "variant": "classic", "id": "", "url": "", "data": "" },
  };
}

const microsoftTokens = { "accessToken": "access", "refreshToken": "rotated", "expiresIn": 3600 };

function microsoftProfile(uuid: string): AccountType {
  const account = profile(uuid);

  return {
    ...account,
    "profile": { ...account.profile, "type": "msa" },
    "msa"    : { "token": "expired", "refreshToken": uuid },
  };
}

test("refresh merges by UUID against the latest persisted accounts", async () => {
  const first = profile("a");
  const second = microsoftProfile("b");
  const added = profile("c");
  const refreshed = {
    ...second,
    "profile": { ...second.profile, "name": "updated" },
    "skin"   : { ...second.skin, "id": "downloaded" },
  };

  using request = spyOn(tokens, "requestMicrosoftTokens").mockResolvedValue(microsoftTokens);
  using complete = spyOn(chain, "completeAuthenticationChain").mockResolvedValue(refreshed);
  using latest = spyOn(reads, "getAccounts").mockResolvedValue([added, second, first]);
  using write = spyOn(fs, "writeTextFile").mockResolvedValue();

  const result = await resolveAccountAtIndex([first, second], 1);

  expect(request).toHaveBeenCalledWith({ "kind": "refresh-token", "refreshToken": "b" });
  expect(complete).toHaveBeenCalledWith({ microsoftTokens });
  expect(result?.accounts).toEqual([added, refreshed, first]);
  expect(JSON.parse(write.mock.calls[0][1])).toEqual([added, refreshed, first]);

  const signedIn = { ...second, "msa": { "token": "new-sign-in", "refreshToken": "new-session" } };

  latest.mockResolvedValue([added, signedIn, first]);
  const superseded = await resolveAccountAtIndex([first, second], 1);

  expect(superseded?.auth.token).toBe("new-sign-in");

  latest.mockResolvedValue([added, first]);
  expect(await resolveAccountAtIndex([first, second], 1)).toBeUndefined();
  expect(write).toHaveBeenCalledTimes(1);
});

test("concurrent refreshes preserve both updates and recover from a failed write", async () => {
  const original = ["a", "b", "removed"].map(uuid => microsoftProfile(uuid));
  let stored = [...original];

  using request = spyOn(tokens, "requestMicrosoftTokens").mockImplementation(async grant => {
    if (grant.kind !== "refresh-token") {
      throw new Error("expected a refresh");
    }

    return { ...microsoftTokens, "accessToken": grant.refreshToken };
  });
  using complete = spyOn(chain, "completeAuthenticationChain")
    .mockImplementation(async ({ microsoftTokens }) => {
      const account = microsoftProfile(microsoftTokens.accessToken);

      return { ...account, "profile": { ...account.profile, "name": "new" } };
    });
  using read = spyOn(reads, "getAccounts").mockImplementation(async () => [...stored]);
  using write = spyOn(fs, "writeTextFile").mockImplementation(async (_, data) => {
    stored = JSON.parse(data);
  });

  write.mockRejectedValueOnce(new Error("write failed"));
  await expect(resolveAccountAtIndex(original, 0)).rejects.toThrow("Failed to save");
  await Promise.all([
    resolveAccountAtIndex(original, 0),
    Configs.updateAccounts(current => [...current, profile("added")]),
    resolveAccountAtIndex(original, 1),
    Configs.updateAccounts(current => current.filter(entry => entry.profile.uuid !== "removed")),
  ]);

  expect(stored.map(({ profile }) => [profile.uuid, profile.name]))
    .toEqual([["a", "new"], ["b", "new"], ["added", "old"]]);
  expect(complete).toHaveBeenCalledTimes(3);
  expect(request).toHaveBeenCalledTimes(3);
  expect(read).toHaveBeenCalledTimes(8);
});

test("Continue returns only auth while the live accounts change", async () => {
  const selected = microsoftProfile("selected");
  const accounts = shallowRef([selected]);
  const edited = [profile("added"), selected];

  using read = spyOn(reads, "getAccounts").mockResolvedValue([selected]);
  using request = spyOn(tokens, "requestMicrosoftTokens").mockRejectedValue(new Error("offline"));
  using confirm = spyOn(dialog, "confirm").mockImplementation(async () => {
    accounts.value = edited;

    return true;
  });

  const result = await resolveAccountAtIndex(accounts.value, 0);

  expect(result?.auth.uuid).toBe("selected");
  expect(result?.accounts).toBeUndefined();
  expect(accounts.value).toBe(edited);
  expect(read).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledTimes(1);
  expect(confirm).toHaveBeenCalledTimes(1);

  read.mockRejectedValue(new Error("unreadable accounts"));
  expect(await ensureFreshAccount(selected)).toEqual({ "account": selected, "status": "failed" });
  const continued = await resolveAccountAtIndex(accounts.value, 1);

  expect(continued?.auth.uuid).toBe("selected");
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(request).toHaveBeenCalledTimes(1);
});

test("an ephemeral offline account launches from an array without storage", async () => {
  using read = spyOn(reads, "getAccounts").mockResolvedValue([]);
  const result = await resolveAccountAtIndex([profile("ephemeral")], 0);

  expect(result?.auth.uuid).toBe("ephemeral");
  expect(result?.accounts).toBeUndefined();
  expect(read).not.toHaveBeenCalled();
});

test("launches and profile refresh share one request and rotated-token write", async () => {
  const account = microsoftProfile("a");
  const refreshed = { ...account, "msa": { "token": "new", "refreshToken": "rotated" } };
  const writing = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();

  using request = spyOn(tokens, "requestMicrosoftTokens").mockResolvedValue(microsoftTokens);
  using complete = spyOn(chain, "completeAuthenticationChain").mockResolvedValue(refreshed);
  using read = spyOn(reads, "getAccounts").mockResolvedValue([account]);
  using write = spyOn(fs, "writeTextFile").mockImplementation(async () => {
    writing.resolve();
    await release.promise;
  });

  const firstLaunch = resolveAccountAtIndex([account], 0);
  const abandoned = Promise.race([firstLaunch, Promise.resolve("cancel")]);
  const launching = resolveAccountAtIndex([account], 0);

  expect(await abandoned).toBe("cancel");
  await writing.promise;
  const profileRefresh = ensureFreshAccount(account, true);

  release.resolve();
  const [firstResult, launchResult, profileResult] = await Promise.all([
    firstLaunch, launching, profileRefresh,
  ]);

  expect(launchResult?.auth.token).toBe("new");
  expect(firstResult?.auth).toEqual(launchResult?.auth);
  expect(profileResult.account).toEqual(refreshed);
  expect(read).toHaveBeenCalledTimes(2);
  expect(request).toHaveBeenCalledTimes(1);
  expect(complete).toHaveBeenCalledTimes(1);
  expect(write).toHaveBeenCalledTimes(1);
  expect(JSON.parse(write.mock.calls[0][1])).toEqual([refreshed]);
});

test("a failed refresh releases the UUID for a later retry", async () => {
  const account = microsoftProfile("a");

  using request = spyOn(tokens, "requestMicrosoftTokens")
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValue(microsoftTokens);
  using complete = spyOn(chain, "completeAuthenticationChain").mockResolvedValue(account);
  using read = spyOn(reads, "getAccounts").mockResolvedValue([account]);
  using write = spyOn(fs, "writeTextFile").mockResolvedValue();

  const failure = await ensureFreshAccount(account);
  const retry = await ensureFreshAccount(account);

  expect(failure.status).toBe("failed");
  expect(retry.status).toBe("refreshed");
  expect(complete).toHaveBeenCalledTimes(1);
  expect(read).toHaveBeenCalledTimes(3);
  expect(request).toHaveBeenCalledTimes(2);
  expect(write).toHaveBeenCalledTimes(1);
});

test("a fresh launch proceeds during a stalled forced refresh or rejected write", async () => {
  const payload = btoa(JSON.stringify({ "exp": (Date.now() / 1000) + 3600 }));
  const account = {
    ...microsoftProfile("a"),
    "msa": { "token": `header.${payload}.signature`, "refreshToken": "a" },
  };

  const stalled = Promise.withResolvers<typeof microsoftTokens>();

  using read = spyOn(reads, "getAccounts").mockResolvedValue([account]);
  using request = spyOn(tokens, "requestMicrosoftTokens")
    .mockReturnValueOnce(stalled.promise)
    .mockResolvedValue(microsoftTokens);
  using complete = spyOn(chain, "completeAuthenticationChain").mockResolvedValue(account);
  using write = spyOn(fs, "writeTextFile").mockRejectedValue(new Error("disk full"));
  using confirm = spyOn(dialog, "confirm").mockResolvedValue(false);

  const first = ensureFreshAccount(account, true);
  const launching = resolveAccountAtIndex([account], 0).then(result => result?.auth.token);

  const launched = await Promise.race([launching, Bun.sleep(0)]);

  stalled.reject(new Error("offline"));
  await expect(first).resolves.toMatchObject({ "status": "failed" });
  expect(launched).toBe(account.msa.token);

  const second = ensureFreshAccount(account, true);
  const retry = resolveAccountAtIndex([account], 0);

  await expect(second).rejects.toThrow("Failed to save");
  const retried = await retry;

  expect(retried?.auth.token).toBe(account.msa.token);
  expect(confirm).not.toHaveBeenCalled();
  expect(request).toHaveBeenCalledTimes(2);
  expect(complete).toHaveBeenCalledTimes(1);
  expect(write).toHaveBeenCalledTimes(1);
  expect(read).toHaveBeenCalledTimes(3);
});

test("a retry uses the saved rotation and preserves concurrent skin edits", async () => {
  const account = microsoftProfile("a");
  const edited = { ...account, "skin": { ...account.skin, "id": "custom" } };
  let stored = [account];

  using read = spyOn(reads, "getAccounts").mockImplementation(async () => stored);
  using write = spyOn(fs, "writeTextFile").mockImplementation(async (_, json) => {
    stored = JSON.parse(json);
  });
  using request = spyOn(tokens, "requestMicrosoftTokens").mockResolvedValue(microsoftTokens);
  using complete = spyOn(chain, "completeAuthenticationChain")
    .mockRejectedValueOnce(new Error("Xbox unavailable"))
    .mockImplementationOnce(async () => {
      account.skin.id = edited.skin.id;
      await Configs.updateAccounts(current => current.map(entry => ({
        ...entry, "skin": account.skin,
      })));

      return {
        ...account,
        "msa" : { "token": "new", "refreshToken": microsoftTokens.refreshToken },
        "skin": { ...account.skin, "id": "remote" },
      };
    });

  const failed = await ensureFreshAccount(account);

  expect(failed.status).toBe("failed");
  expect(stored).toEqual([{
    ...account, "msa": { "token": "expired", "refreshToken": microsoftTokens.refreshToken },
  }]);
  const retry = await ensureFreshAccount(account);

  expect(request.mock.calls[1][0]).toEqual({
    "kind": "refresh-token", "refreshToken": microsoftTokens.refreshToken,
  });
  expect(retry.status).toBe("refreshed");
  expect(retry.account.skin).toEqual(edited.skin);
  expect(stored[0].skin).toEqual(edited.skin);
  expect(stored[0].msa?.token).toBe("new");
  expect(read).toHaveBeenCalledTimes(5);
  expect(write).toHaveBeenCalledTimes(3);
  expect(complete).toHaveBeenCalledTimes(2);
});

test("saving a partial rotation respects newer sessions, removal and write failures", async () => {
  const account = microsoftProfile("a");
  const signedIn = { ...account, "msa": { "token": "new-sign-in", "refreshToken": "new-session" } };

  using request = spyOn(tokens, "requestMicrosoftTokens").mockResolvedValue(microsoftTokens);
  using complete = spyOn(chain, "completeAuthenticationChain").mockRejectedValue(new Error("Xbox"));
  using read = spyOn(reads, "getAccounts");
  using write = spyOn(fs, "writeTextFile").mockRejectedValue(new Error("disk full"));

  for (const latest of [[signedIn], [], [account]]) {
    read.mockResolvedValueOnce([account]).mockResolvedValueOnce(latest);

    const result = await ensureFreshAccount(account);

    expect(result).toEqual({ account, "status": "failed" });
  }

  expect(request).toHaveBeenCalledTimes(3);
  expect(complete).toHaveBeenCalledTimes(3);
  expect(write).toHaveBeenCalledTimes(1);
});
