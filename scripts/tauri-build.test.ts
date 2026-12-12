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

import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { scripts } from "../package.json";

describe.if(process.platform === "linux")("Tauri build", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "kaede-test-"));
  });

  afterEach(() => {
    rmSync(root, { "recursive": true });
  });

  type BuildResult = number | "SIGINT" | "SIGTERM";

  async function startBuild(): Promise<{
    "directory": string;
    "finish"   : (result: BuildResult) => Promise<void>;
  }> {
    const runner = `
      import { runBuild } from "./scripts/tauri-build.ts";
      const child = await runBuild(["sh", "-euc", process.argv[1]]);
      console.log(child.signalCode ?? child.exitCode);
    `;
    const build = `
      test "$TMPDIR" = "$TMP"
      test "$TMPDIR" = "$TEMP"
      test "$TMPDIR" = "$TEMPDIR"
      mkdir "$TMPDIR/appimage_extracted_stub"
      echo "$TMPDIR"
      read -r code
      exit "$code"
    `;
    const child = Bun.spawn([process.execPath, "-e", runner, build], {
      "env"  : { ...process.env, "TMPDIR": root },
      "stdin": "pipe",
    });
    const reader = child.stdout.getReader();
    const { value } = await reader.read();
    const decoder = new TextDecoder;
    const directory = decoder.decode(value).trim();

    expect(directory).toStartWith(path.join(root, "kaede-tauri-build-"));
    expect(existsSync(path.join(directory, "appimage_extracted_stub"))).toBe(true);

    async function finish(result: BuildResult): Promise<void> {
      if (typeof result === "number") {
        child.stdin.write(`${result}\n`);
        child.stdin.end();
      } else {
        child.kill(result);
      }

      expect(await child.exited).toBe(0);
      const status = await reader.read();

      expect(decoder.decode(status.value).trim()).toBe(String(result));
      expect(existsSync(directory)).toBe(false);
    }

    return { finish, directory };
  }

  for (const code of [0, 23]) {
    test(`isolates all temporary paths and cleans up after exit ${code}`, async () => {
      const { finish } = await startBuild();

      await finish(code);
      expect(readdirSync(root)).toEqual([]);
    });
  }

  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    test(`forwards ${signal} and cleans up`, async () => {
      const { finish } = await startBuild();

      await finish(signal);
      expect(readdirSync(root)).toEqual([]);
    });
  }

  test("overlapping builds clean up only their own directories", async () => {
    const first = await startBuild();
    const second = await startBuild();

    expect(first.directory).not.toBe(second.directory);
    await first.finish(0);
    expect(existsSync(second.directory)).toBe(true);
    await second.finish(0);
    expect(readdirSync(root)).toEqual([]);
  });

  const wrapper = "bun scripts/tauri-build.ts";

  for (const [script, command] of [
    ["build", wrapper],
    ["build:debug", `${wrapper} --debug`],
    ["build:hmr", `NODE_ENV=development ${wrapper} --config src-tauri/tauri.hmr.conf.json`],
  ] as const) {
    test(`${script} runs Tauri build and leaves no temporary files`, async () => {
      expect(scripts[script]).toBe(command);

      const child = Bun.spawn([process.execPath, "run", script, "--", "--help"], {
        "env": { ...process.env, "TMPDIR": root },
      });
      const output = await child.stdout.text();

      expect(await child.exited).toBe(0);
      expect(output).toContain("build [OPTIONS]");
      expect(output).toContain("--no-bundle");
      expect(readdirSync(root)).toEqual([]);
    });
  }
});
