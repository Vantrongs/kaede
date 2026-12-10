import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { mockIPC } from "@tauri-apps/api/mocks";
import { expect, mock, spyOn, test } from "bun:test";
import { shallowRef } from "vue";

import { ActionKeys } from "@/constants/application.ts";
import { ActionRegistry } from "@/extendable/action-registry.ts";
import Auth from "@/lib/auth";
import type { AccountType } from "@/types/configs/account.type.ts";

import { withTestWindow } from "../../../scripts/setup-tests.ts";
import { declareActionRegistry } from "./declare-action-registry.ts";

function offlineAccount(uuid: string): AccountType {
  return {
    "profile": { uuid, "type": "offline", "name": "old" },
    "msa"    : null,
    "skin"   : { "variant": "classic", "id": "", "url": "", "data": "" },
  };
}

for (const action of [ActionKeys.AccountsRefresh, ActionKeys.AccountsRemove]) {
  test(action + " keeps accounts after a failed save", () => withTestWindow(async () => {
    const account = offlineAccount("a");
    const original = [account];
    const accounts = shallowRef(original);
    const refreshed = { ...account, "profile": { ...account.profile, "name": "updated" } };
    const handlers = { "pending": mock(), "success": mock(), "error": mock(), "reset": mock() };
    const attempts: Array<Array<AccountType>> = [];

    using fresh = spyOn(Auth, "ensureFreshAccount").mockResolvedValue({
      "status": "refreshed", "account": refreshed,
    });

    mockIPC((command, arguments_) => {
      if (command === "plugin:dialog|message") return "Ok";
      if (command === "plugin:fs|read_file") {
        return (new TextEncoder).encode(JSON.stringify(original));
      }
      if (command === "publish_text") {
        attempts.push(JSON.parse((arguments_ as { "contents": string }).contents));
        throw new Error("Cannot write accounts");
      }
      throw new Error(command);
    });

    declareActionRegistry();
    await ActionRegistry.execute(action, { account, accounts, handlers });
    expect(fresh).toHaveBeenCalledTimes(action === ActionKeys.AccountsRefresh ? 1 : 0);
    expect(attempts).toEqual([action === ActionKeys.AccountsRefresh ? [refreshed] : []]);
    expect(accounts.value).toBe(original);
    expect(handlers.error).toHaveBeenCalledWith(
      action === ActionKeys.AccountsRefresh
        ? "Failed to save the refreshed account"
        : "Failed to save the account removal",
      expect.objectContaining({ "message": expect.stringContaining("Cannot write accounts") }),
    );
    expect(handlers.success).not.toHaveBeenCalled();
  }));
}

test("overlapping removals and refresh retain every change", () => withTestWindow(async () => {
  const [a, b, c] = ["a", "b", "c"].map(uuid => offlineAccount(uuid));
  const accounts = shallowRef([a, b, c]);
  const refreshed = { ...c, "profile": { ...c.profile, "name": "updated" } };
  const handlers = { "pending": mock(), "success": mock(), "error": mock(), "reset": mock() };
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const directory = await mkdtemp(path.join(tmpdir(), "kaede-accounts-"));
  const file = Bun.file(path.join(directory, "accounts.json"));

  using fresh = spyOn(Auth, "ensureFreshAccount").mockResolvedValue({
    "status": "refreshed", "account": refreshed,
  });

  try {
    await Bun.write(file, JSON.stringify(accounts.value));
    mockIPC(async (command, arguments_) => {
      if (command === "plugin:dialog|message") return "Ok";
      if (command === "plugin:fs|read_file") return file.bytes();
      if (command === "publish_text") {
        started.resolve();
        await release.promise;
        await Bun.write(file, (arguments_ as { "contents": string }).contents);

        return;
      }
      throw new Error(command);
    });

    declareActionRegistry();
    const run = (action: string, account: AccountType): Promise<boolean> => (
      ActionRegistry.execute(action, { account, accounts, handlers })
    );
    const removeA = run(ActionKeys.AccountsRemove, a);

    await Promise.race([started.promise, removeA]);
    const removeB = run(ActionKeys.AccountsRemove, b);
    const refreshC = run(ActionKeys.AccountsRefresh, c);

    release.resolve();
    await Promise.all([removeA, removeB, refreshC]);
    expect(fresh).toHaveBeenCalledWith(c, true);
    expect(handlers.success).toHaveBeenCalledTimes(3);
    expect(handlers.error).not.toHaveBeenCalled();
    expect(accounts.value).toEqual([refreshed]);
    expect(await file.json()).toEqual([refreshed]);
  } finally {
    release.resolve();
    await rm(directory, { "recursive": true });
  }
}));
