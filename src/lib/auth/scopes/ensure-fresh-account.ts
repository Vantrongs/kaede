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

  if (pending) {
    return pending;
  }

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

    return {
      account,
      "status": "fresh",
    };
  }

  const refresh = refreshAccount(account, account.msa.refreshToken)
    .finally(() => pendingRefreshes.delete(uuid));

  pendingRefreshes.set(uuid, refresh);

  return refresh;
}

async function refreshAccount(
  account: AccountType,
  refreshToken: string,
): Promise<EnsureFreshResultType> {
  log.warn(
    __PRE_BUNDLED_FILENAME__,
    `The Minecraft token of '${account.profile.name}' is now refreshing`,
  );

  let refreshed: AccountType;

  try {
    const microsoftTokens: MicrosoftTokensType = await requestMicrosoftTokens({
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

    return {
      account,
      "status": "failed",
    };
  }

  if (refreshed.profile.uuid !== account.profile.uuid) {
    throw new Error("The refreshed account does not match the selected profile");
  }

  const accounts = await Configs.updateAccounts(current => {
    const index = current.findIndex(({ profile }) => profile.uuid === account.profile.uuid);

    if (index === -1 || current[index].msa?.refreshToken !== refreshToken) {
      return;
    }

    const next = [...current];

    next[index] = refreshed;

    return next;
  });
  const stored = accounts.find(({ profile }) => profile.uuid === account.profile.uuid);

  if (stored && stored !== refreshed) {
    return { "account": stored, "status": "fresh" };
  }

  return { "account": refreshed, "status": "refreshed", "accounts": stored && accounts };
}
