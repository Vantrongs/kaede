import type { ConfigType } from "@/types/configs/config.type.ts";

const loadedDirectories = new WeakMap<object, Set<string>>;
const stateSources = new WeakMap<object, { "directory": string; "initial": ConfigType }>;

export function markLoadedConfig(config: ConfigType, directory: string): ConfigType {
  const directories = loadedDirectories.get(config);

  if (directories) directories.add(directory);
  else loadedDirectories.set(config, new Set([directory]));

  return config;
}

export function bindConfigState(state: ConfigType, initial: ConfigType, directory: string): void {
  if (loadedDirectories.get(initial)?.has(directory)) {
    stateSources.set(state, { directory, initial });
  }
}

export function getConfigBaseline(state: ConfigType, directory: string): ConfigType | undefined {
  const source = stateSources.get(state);

  return source?.directory === directory ? source.initial : undefined;
}
