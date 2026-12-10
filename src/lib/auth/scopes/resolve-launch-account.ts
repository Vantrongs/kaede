/*
 * Kaede, a Minecraft Launcher
 * Copyright (C) 2026  windstone <notwindstone@gmail.com> and contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

import { confirm } from "@tauri-apps/plugin-dialog";
import { isRef, unref } from "vue";

import { buildLaunchAuth } from "@/lib/auth/scopes/build-launch-auth.ts";
import { ensureFreshAccount } from "@/lib/auth/scopes/ensure-fresh-account.ts";
import Configs from "@/lib/configs";
import { log } from "@/lib/logging/log.ts";
import { globalStates } from "@/states/global.ts";
import type { LaunchAuthType } from "@/types/auth/microsoft-auth.type.ts";
import type { AccountType, WrappedAccountsType } from "@/types/configs/account.type.ts";

/**
 * Returning undefined means no instance will be launched
 *
 * @param accounts - live accounts or a snapshot of stored accounts
 */
export async function resolveLaunchAccount(
  accounts: Array<AccountType> | WrappedAccountsType,
): Promise<{
  "auth"    : LaunchAuthType;
  "accounts": Array<AccountType>;
} | undefined> {
  return resolveAccountAtIndex(accounts, globalStates.selected.account);
}

export async function resolveAccountAtIndex(
  accounts: Array<AccountType> | WrappedAccountsType,
  selectedIndex: number,
): ReturnType<typeof resolveLaunchAccount> {
  const activeAccount: AccountType | undefined = unref(accounts)[selectedIndex];

  if (!activeAccount) {
    log.info(
      __PRE_BUNDLED_FILENAME__,
      "No accounts are present",
    );

    return undefined;
  }

  const result = await ensureFreshAccount(activeAccount);

  if (result.status === "failed") {
    const toContinue: boolean = await confirm(
      "An error happened while refreshing a token for the selected account." +
      "\n" +
      "Do you want to continue launching Minecraft? You won't be able to play on premium servers.",
      "Account refreshing",
    );

    if (!toContinue) {
      return undefined;
    }
  }

  if (result.status === "refreshed") {
    if (!result.accounts) {
      return;
    }

    if (isRef(accounts)) {
      accounts.value = result.accounts;
    }

    return { "auth": buildLaunchAuth(result.account), "accounts": result.accounts };
  }

  const current = isRef(accounts)
    ? accounts.value
    : await Configs.updateAccounts((): undefined => {});
  const selected = current.find(({ profile }) => profile.uuid === activeAccount.profile.uuid);

  if (selected) {
    return { "auth": buildLaunchAuth(selected), "accounts": current };
  }
}
