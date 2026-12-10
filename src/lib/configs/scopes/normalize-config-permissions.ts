import { normalizeGrantStore, readRawPermissions } from "@/lib/permissions/grant-store.ts";
import type { ConfigType } from "@/types/configs/config.type.ts";

export function normalizeConfigPermissions(config: ConfigType): ConfigType {
  if (!config.extensions || typeof config.extensions !== "object") {
    return config;
  }

  return {
    ...config,
    "extensions": {
      ...config.extensions,
      "permissions": normalizeGrantStore(readRawPermissions(config.extensions)),
    },
  };
}
