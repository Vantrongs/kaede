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

export async function writeAccounts(input: AccountWrite): Promise<boolean> {
  try {
    await serializeWrite(() => writeAccountsOrThrow(input));
    log.debug(__PRE_BUNDLED_FILENAME__, "Successfully wrote the accounts file");

    return true;
  } catch (error) {
    log.error(
      __PRE_BUNDLED_FILENAME__, "Failed to write the accounts file:", Errors.prettify(error),
    );

    return false;
  }
}

async function writeAccountsOrThrow({ accounts, baseDirectory }: AccountWrite): Promise<void> {
  for (const [index, entry] of accounts.entries()) {
    if (!Schemas.AccountValidator.Check(entry)) {
      const details = await Schemas.AccountValidator.Errors(entry);

      throw new Error(`Invalid accounts file entry at index ${index}: ${JSON.stringify(details)}`);
    }
  }

  const accountsPath = FileManager.join(
    baseDirectory ?? FileManager.getBaseDirectory(),
    FileStructure.Files.Accounts,
  );

  await publishText(accountsPath, JSON.stringify(accounts, null, 2), true);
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
      await writeAccountsOrThrow({ "accounts": next });
    } catch (error) {
      const message = typeof error === "string" ? error : Errors.extract(error).message;

      const wrapped = new Error(`Failed to save the updated accounts: ${message}`);

      Object.defineProperty(wrapped, "cause", {
        "value": error, "writable": true, "enumerable": false, "configurable": true,
      });
      throw wrapped;
    }

    return next;
  });
}
