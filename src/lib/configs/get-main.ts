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
import { markLoadedConfig } from "@/lib/configs/config-state.ts";
import { regenerateConfigFile } from "@/lib/configs/scopes/regenerate-config-file.ts";
import FileManager from "@/lib/file-manager";
import Hooks from "@/lib/hooks";
import Schemas from "@/lib/schemas";
import type { ParsedFile } from "@/types/application/parsed-file.type.ts";
import type { ConfigType } from "@/types/configs/config.type.ts";

export async function getMain(properties?: Partial<{
  "baseDirectory": string;
  "parsedFile"   : ParsedFile;
}>, regenerate = regenerateConfigFile): Promise<ConfigType> {
  const baseDirectory: string = properties?.baseDirectory ?? FileManager.getBaseDirectory();
  const parsedFile = properties?.parsedFile;
  const configFileDirectory = FileManager.join(baseDirectory, FileStructure.Files.Config);

  const hooksResult: "continue" | ConfigType | undefined =
    await Hooks.catchAsyncResponseHooks<ConfigType>({
      "scope" : "onConfigFileGet",
      "toPass": configFileDirectory,
      "timing": "before",
    });

  if (hooksResult !== "continue" && hooksResult !== undefined) {
    // A hook can return an object tagged by an earlier disk load.
    return { ...hooksResult };
  }

  const config = await readConfig(parsedFile, () => regenerate({
    baseDirectory, configFileDirectory,
  }));

  return markLoadedConfig(config, baseDirectory);
}

async function readConfig(
  parsedFile: ParsedFile | undefined, regenerate: () => Promise<ConfigType>,
): Promise<ConfigType> {
  if (parsedFile?.status === "corrupt") {
    return regenerate();
  }

  const parsedConfig: unknown = parsedFile?.status === "loaded"
    ? parsedFile.data
    : await regenerate();

  if (typeof parsedConfig !== "object" || parsedConfig === null || Array.isArray(parsedConfig)) {
    return regenerate();
  }

  const configId: string =
    [
      "[(keys)",
      Object
        .getOwnPropertyNames(parsedConfig)
        .join(", "),
      "]",
    ].join(" ");
  const config: ConfigType | false = Schemas.validate.config({
    "value": parsedConfig,
    "label": "config file",
    "info" : {
      "id": configId,
    },
  });

  if (config === false) {
    return regenerate();
  }

  const result = await Hooks.catchAsyncResponseHooks<ConfigType>({
    "scope" : "onConfigFileGet",
    "timing": "after",
    "toPass": config,
  });

  return result === "continue" || result === undefined ? config : result;
}
