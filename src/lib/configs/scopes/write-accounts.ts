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

import FileStructure from "@/constants/file-structure.ts";
import Errors from "@/lib/errors";
import FileManager from "@/lib/file-manager";
import { publishText } from "@/lib/file-manager/publish-text.ts";
import { log } from "@/lib/logging/log.ts";
import Schemas from "@/lib/schemas";
import type { AccountType } from "@/types/configs/account.type.ts";

import { getAccounts } from "./get-accounts.ts";

let accountWriteChain: Promise<void> = Promise.resolve();

function serializeWrite<T>(operation: () => Promise<T>): Promise<T> {
  const result = accountWriteChain.then(operation);

  accountWriteChain = result.then(() => {}, () => {});

  return result;
}

type AccountWrite = {
  "accounts"      : Array<AccountType>;
  "baseDirectory"?: string;
};

export function writeAccounts(input: AccountWrite): Promise<boolean> {
  return serializeWrite(() => persistAccounts(input)).then(() => true, () => false);
}

async function persistAccounts({ accounts, baseDirectory }: AccountWrite): Promise<void> {
  for (const [index, entry] of accounts.entries()) {
    const account: AccountType | false = Schemas.validate.account({
      "value": entry,
      "label": "account data (before writing)",
      "info" : {
        "id"   : entry?.profile?.name,
        "index": index,
      },
    });

    if (account === false) {
      throw new Error(`Invalid accounts file entry at index ${index}`);
    }
  }

  try {
    const accountsPath = FileManager.join(
      baseDirectory ?? FileManager.getBaseDirectory(),
      FileStructure.Files.Accounts,
    );

    await publishText(accountsPath, JSON.stringify(accounts, null, 2), true);
  } catch (error) {
    log.error(
      __PRE_BUNDLED_FILENAME__, "Failed to write the accounts file:", Errors.prettify(error),
    );
    throw error;
  }
  log.debug(__PRE_BUNDLED_FILENAME__, "Successfully wrote the accounts file");
}

export function updateAccounts(
  mutate: (current: ReadonlyArray<AccountType>) => Array<AccountType> | undefined,
): Promise<Array<AccountType>> {
  return serializeWrite(async () => {
    const current = await getAccounts();
    const next = mutate(current);

    if (!next) {
      return current;
    }

    try {
      await persistAccounts({ "accounts": next });
    } catch (error) {
      throw new Error("Failed to save the updated accounts", { "cause": error });
    }

    return next;
  });
}
