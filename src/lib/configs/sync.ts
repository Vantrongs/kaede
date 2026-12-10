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
import { getConfigBaseline } from "@/lib/configs/config-state.ts";
import FileManager from "@/lib/file-manager";
import { publishText } from "@/lib/file-manager/publish-text.ts";
import { globalStates } from "@/states/global.ts";
import type { ConfigType } from "@/types/configs/config.type.ts";

type PersistedConfig = ConfigType & Partial<Record<`config/${string}`, unknown>>;

export function projectConfig(states: PersistedConfig): PersistedConfig {
  const sourceLogs: Record<string, unknown> = states.logs;
  const logs: Record<string, unknown> = {
    "__proto__": null,
    "show"     : false,
    "mode"     : "kaede-launcher",
  };

  for (const key of Object.keys(sourceLogs)) {
    if (key !== "show" && key !== "mode") logs[key] = sourceLogs[key];
  }
  const currentConfigStates: PersistedConfig = {
    "development": states.development,
    "extensions" : states.extensions,
    "ui"         : states.ui,
    "selected"   : states.selected,
    "locale"     : states.locale,
    "logs"       : logs as ConfigType["logs"],
    "java"       : states.java,
    "minecraft"  : states.minecraft,
  };

  for (const key of Object.keys(states)) {
    if (key.startsWith("config/")) {
      const extensionKey = key as `config/${string}`;

      currentConfigStates[extensionKey] = states[extensionKey];
    }
  }

  return currentConfigStates;
}

export function createStateSync<T extends object>(
  file: string,
  getBaseline: (state: T, directory: string) => T | undefined,
  current: () => T,
  project: (state: T) => object = state => state,
) {
  let lastState: T | undefined;
  let lastPath: string | undefined;
  let lastWritten: string | null = null;
  let queued = Promise.resolve();

  async function write(state: T, directory: string): Promise<void> {
    const baseline = getBaseline(state, directory);

    if (!baseline) return;
    const path = FileManager.join(directory, file);

    try {
      if (state !== lastState || path !== lastPath) {
        lastState = state;
        lastPath = path;
        lastWritten = JSON.stringify(project(baseline), null, 2);
      }
      const contents = JSON.stringify(project(state), null, 2);

      if (contents === lastWritten) return;
      await publishText(path, contents);
      lastWritten = contents;
    } catch (error) {
      if (lastState === state && lastPath === path) lastWritten = null;
      throw error;
    }
  }

  return (): Promise<void> => {
    const state = current();
    const directory = FileManager.getBaseDirectory();

    if (!state || !getBaseline(state, directory)) return Promise.resolve();
    const result = queued.then(() => write(state, directory));

    queued = result.catch(() => {});

    return result;
  };
}

export const sync = createStateSync(
  FileStructure.Files.Config,
  getConfigBaseline,
  () => globalStates,
  projectConfig,
);
