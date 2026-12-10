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

import { MicrosoftAuth } from "@/constants/launcher.ts";
import {
  completeAuthenticationChain,
} from "@/lib/auth/scopes/complete-authentication-chain.ts";
import { decodeJwtPayload } from "@/lib/auth/scopes/decode-jwt-payload.ts";
import { requestMicrosoftTokens } from "@/lib/auth/scopes/request-microsoft-tokens.ts";
import Configs from "@/lib/configs";
import Errors from "@/lib/errors";
import { log } from "@/lib/logging/log.ts";
import type {
  EnsureFreshResultType,
  MicrosoftTokensType,
} from "@/types/auth/microsoft-auth.type.ts";
import type { AccountType } from "@/types/configs/account.type.ts";

const pendingRefreshes = (new Map<string, Promise<EnsureFreshResultType>>);

export async function ensureFreshAccount(
  account: AccountType,
  forceRefresh?: boolean,
): Promise<EnsureFreshResultType> {
  if (account.msa === null) {
    return {
      account,
      "status": "fresh",
    };
  }

  const uuid = account.profile.uuid;
  const pending = pendingRefreshes.get(uuid);

  const payload: Record<string, unknown> | null = decodeJwtPayload(account.msa.token);
  const expiration: number = typeof payload?.exp === "number"
    ? payload.exp * 1000
    // Just assume it is zero to refresh the token
    : 0;

  if (!forceRefresh && expiration - MicrosoftAuth.ExpirationMargin > Date.now()) {
    log.debug(
      __PRE_BUNDLED_FILENAME__,
      `The Minecraft token of '${account.profile.name}' is still fresh`,
    );

    const fresh = { account, "status": "fresh" } as const;

    return pending
      ? pending.then(result => (result.status === "failed" ? fresh : result), () => fresh)
      : fresh;
  }

  if (pending) {
    return pending;
  }

  const refresh = refreshAccount(account, account.msa)
    .finally(() => pendingRefreshes.delete(uuid));

  pendingRefreshes.set(uuid, refresh);

  return refresh;
}

async function refreshAccount(
  account: AccountType,
  credentials: NonNullable<AccountType["msa"]>,
): Promise<EnsureFreshResultType> {
  log.warn(
    __PRE_BUNDLED_FILENAME__,
    `The Minecraft token of '${account.profile.name}' is now refreshing`,
  );

  const originalSkin = { ...account.skin };

  // A previous attempt may have saved a rotated refresh token before Minecraft auth failed.
  const snapshot = await Configs.updateAccounts((): undefined => {});
  const stored = snapshot.find(({ profile }) => profile.uuid === account.profile.uuid);

  const refreshToken = stored?.msa?.token === credentials.token
    ? stored.msa.refreshToken
    : credentials.refreshToken;

  let microsoftTokens: MicrosoftTokensType | undefined;
  let refreshed: AccountType;

  try {
    microsoftTokens = await requestMicrosoftTokens({
      "kind": "refresh-token",
      refreshToken,
    });

    refreshed = await completeAuthenticationChain({
      microsoftTokens,
    });
  } catch (error: unknown) {
    log.error(
      __PRE_BUNDLED_FILENAME__,
      `Failed to refresh the '${account.profile.name}' account:`,
      Errors.prettify(error),
    );

    const rotated = microsoftTokens?.refreshToken;

    if (rotated && rotated !== refreshToken) {
      try {
        await updateMatchingAccount(account.profile.uuid, refreshToken, (current, msa) => ({
          ...current,
          "msa": { ...msa, "refreshToken": rotated },
        }));
      } catch (writeError: unknown) {
        log.error(
          __PRE_BUNDLED_FILENAME__,
          "Failed to save the rotated Microsoft refresh token:",
          Errors.prettify(writeError),
        );
      }
    }

    return {
      account,
      "status": "failed",
    };
  }

  if (refreshed.profile.uuid !== account.profile.uuid) {
    throw new Error("The refreshed account does not match the selected profile");
  }

  let merged: AccountType | undefined;
  const accounts = await updateMatchingAccount(account.profile.uuid, refreshToken, current => {
    const skin = current.skin;
    const skinEdited = skin.id !== originalSkin.id || skin.url !== originalSkin.url
      || skin.variant !== originalSkin.variant || skin.data !== originalSkin.data;

    merged = {
      ...current,
      ...refreshed,
      "profile": { ...current.profile, ...refreshed.profile },
      "skin"   : skinEdited ? skin : { ...skin, ...refreshed.skin },
    };

    return merged;
  });

  if (merged) {
    return { "account": merged, "status": "refreshed", accounts };
  }

  const latest = accounts.find(({ profile }) => profile.uuid === account.profile.uuid);

  return latest
    ? { "account": latest, "status": "fresh" }
    : { "account": refreshed, "status": "refreshed" };
}

function updateMatchingAccount(
  uuid: string,
  refreshToken: string,
  update: (current: AccountType, msa: NonNullable<AccountType["msa"]>) => AccountType,
): Promise<Array<AccountType>> {
  return Configs.updateAccounts(current => {
    const index = current.findIndex(({ profile }) => profile.uuid === uuid);
    const entry = current[index];

    if (entry?.msa?.refreshToken !== refreshToken) {
      return;
    }

    const next = [...current];

    next[index] = update(entry, entry.msa);

    return next;
  });
}
