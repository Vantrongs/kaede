import Configs from "@/lib/configs";
import { setConfigStoreBlocked } from "@/lib/configs/sync.ts";
import Errors from "@/lib/errors";
import { log } from "@/lib/logging/log.ts";
import type { ParsedFile } from "@/types/application/parsed-file.type.ts";
import type { ConfigType } from "@/types/configs/config.type.ts";

export async function getSafeConfigFile(properties?: Partial<{
  "baseDirectory": string;
  "parsedFile"   : ParsedFile;
}>): Promise<ConfigType> {
  try {
    log.debug(__PRE_BUNDLED_FILENAME__, "Getting a config file");

    const config = await Configs.get(properties);

    setConfigStoreBlocked(false, properties?.baseDirectory);

    return config;
  } catch (error: unknown) {
    setConfigStoreBlocked(true, properties?.baseDirectory);
    log.error(
      __PRE_BUNDLED_FILENAME__,
      "Failed to get a config file:",
      Errors.prettify(error),
    );
    log.debug(__PRE_BUNDLED_FILENAME__, "Getting a default config");

    return Configs.getDefault();
  }
}
