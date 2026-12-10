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
  const refreshed = { ...second, "profile": { ...second.profile, "name": "updated" } };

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
  expect(read).toHaveBeenCalledTimes(5);
});

test("Continue uses the live account after edits and aborts if it was removed", async () => {
  const selected = microsoftProfile("selected");
  const added = profile("added");
  const updated = { ...selected, "profile": { ...selected.profile, "name": "updated" } };
  const accounts = shallowRef([selected]);

  using request = spyOn(tokens, "requestMicrosoftTokens").mockRejectedValue(new Error("offline"));
  using write = spyOn(fs, "writeTextFile").mockResolvedValue();
  using confirm = spyOn(dialog, "confirm").mockImplementation(async () => {
    accounts.value = [added, updated];

    return true;
  });

  const result = await resolveAccountAtIndex(accounts, 0);

  expect(result?.auth.username).toBe("updated");
  expect(result?.accounts).toBe(accounts.value);
  expect(accounts.value).toEqual([added, updated]);
  confirm.mockImplementation(async () => {
    accounts.value = [added];

    return true;
  });
  expect(await resolveAccountAtIndex(accounts, 1)).toBeUndefined();
  expect(accounts.value).toEqual([added]);
  expect(request).toHaveBeenCalledTimes(2);
  expect(write).not.toHaveBeenCalled();
});

test("a fresh launch keeps edits made before account resolution finishes", async () => {
  const selected = profile("selected");
  const accounts = shallowRef([selected]);
  const launching = resolveAccountAtIndex(accounts, 0);
  const updated = [profile("added"), selected];

  accounts.value = updated;
  const result = await launching;

  expect(result?.auth.uuid).toBe("selected");
  expect(result?.accounts).toBe(updated);
  expect(accounts.value).toBe(updated);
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
  expect(read).toHaveBeenCalledTimes(1);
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
  expect(read).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledTimes(2);
  expect(write).toHaveBeenCalledTimes(1);
});
