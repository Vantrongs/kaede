import { mockIPC } from "@tauri-apps/api/mocks";
import { expect, mock, spyOn, test } from "bun:test";
import { shallowRef } from "vue";

import { ActionKeys } from "@/constants/application.ts";
import { ActionRegistry } from "@/extendable/action-registry.ts";
import Auth from "@/lib/auth";
import type { AccountType } from "@/types/configs/account.type.ts";

import { withTestWindow } from "../../../scripts/setup-tests.ts";
import { declareActionRegistry } from "./declare-action-registry.ts";

for (const action of [ActionKeys.AccountsRefresh, ActionKeys.AccountsRemove]) {
  test(action + " keeps accounts after a failed save", () => withTestWindow(async () => {
    const account: AccountType = {
      "profile": { "uuid": "a", "type": "offline", "name": "old" },
      "msa"    : null,
      "skin"   : { "variant": "classic", "id": "", "url": "", "data": "" },
    };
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
    expect(handlers.error).toHaveBeenCalledTimes(1);
    expect(handlers.success).not.toHaveBeenCalled();
  }));
}
