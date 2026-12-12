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

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

export async function runBuild(command: string[]): Promise<Bun.Subprocess> {
  const linux = process.platform === "linux";
  let directory: string | undefined;
  let child: Bun.Subprocess;
  let forwarding = false;

  // Tauri and its build tools share the same temporary directory and process group.
  function forward(signal: NodeJS.Signals): void {
    try {
      process.kill(-child.pid, signal);
    } catch (error) {
      // The group can exit before Bun reports the child's status.
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") {
        throw error;
      }
    }
  }

  try {
    if (linux) {
      directory = mkdtempSync(path.join(tmpdir(), "kaede-tauri-build-"));
    }

    child = Bun.spawn(command, {
      "stdio": ["inherit", "inherit", "inherit"],
      "env"  : directory ? {
        ...process.env,
        "TMPDIR" : directory,
        "TMP"    : directory,
        "TEMP"   : directory,
        "TEMPDIR": directory,
      } : process.env,
      "detached": linux,
    });

    if (linux) {
      process.on("SIGINT", forward);
      process.on("SIGTERM", forward);
      forwarding = true;
    }

    await child.exited;

    return child;
  } finally {
    if (forwarding) {
      process.off("SIGINT", forward);
      process.off("SIGTERM", forward);
    }

    if (directory) {
      rmSync(directory, { "recursive": true, "force": true });
    }
  }
}

if (import.meta.main) {
  const cli = Bun.resolveSync("@tauri-apps/cli/tauri.js", import.meta.dir);
  const child = await runBuild([process.execPath, cli, "build", ...process.argv.slice(2)]);

  if (child.signalCode === null) {
    process.exitCode = child.exitCode;
  } else {
    process.kill(process.pid, child.signalCode);
  }
}
