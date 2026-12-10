import { GlobalInternals } from "@/extendable/global-internals.ts";
import { getDefaultConfig } from "@/lib/configs/scopes/get-default-config.ts";
import { declareGlobalStates, globalStates } from "@/states/global.ts";
import type { ConfigType } from "@/types/configs/config.type.ts";

export async function declareTestGlobalStates(config?: ConfigType): Promise<typeof globalStates> {
  const previous = GlobalInternals.initialConfig;

  GlobalInternals.initialConfig = config ?? await getDefaultConfig();
  Object.assign(globalThis, {
    "window"  : { "__KAEDE__": { "states": {} } },
    "location": { "search": "" },
  });
  try {
    declareGlobalStates();

    return globalStates;
  } finally {
    GlobalInternals.initialConfig = previous;
    Reflect.deleteProperty(globalThis, "window");
    Reflect.deleteProperty(globalThis, "location");
  }
}
