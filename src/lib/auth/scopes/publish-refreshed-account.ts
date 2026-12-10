import type { AccountType, WrappedAccountsType } from "@/types/configs/account.type.ts";

export function publishRefreshedAccount(
  accounts: WrappedAccountsType,
  refreshed: AccountType,
): boolean {
  const index = accounts.value.findIndex(({ profile }) => profile.uuid === refreshed.profile.uuid);

  if (index === -1) {
    return false;
  }

  const next = [...accounts.value];

  next[index] = refreshed;
  accounts.value = next;

  return true;
}
