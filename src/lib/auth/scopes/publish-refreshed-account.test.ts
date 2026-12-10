import { expect, test } from "bun:test";
import { shallowRef } from "vue";

import type { AccountType } from "@/types/configs/account.type.ts";

import { publishRefreshedAccount } from "./publish-refreshed-account.ts";

test("refresh publication preserves other live entries and skips removed accounts", () => {
  const account: AccountType = {
    "profile": { "uuid": "selected", "type": "msa", "name": "old" },
    "msa"    : { "token": "expired", "refreshToken": "first" },
    "skin"   : { "variant": "classic", "id": "", "url": "", "data": "" },
  };
  const refreshed = { ...account, "msa": { "token": "new", "refreshToken": "rotated" } };
  const edited = { ...account, "profile": { ...account.profile, "uuid": "other", "name": "edit" } };
  const live = shallowRef([edited, account]);

  expect(publishRefreshedAccount(live, refreshed)).toBe(true);
  expect(live.value).toEqual([edited, refreshed]);

  const remaining = [edited];

  live.value = remaining;
  expect(publishRefreshedAccount(live, refreshed)).toBe(false);
  expect(live.value).toBe(remaining);
});
