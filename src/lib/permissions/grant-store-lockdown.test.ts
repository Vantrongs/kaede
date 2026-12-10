import { expect, test } from "bun:test";

test("legacy grant keys remain writable, observable and persistent after SES lockdown", () => {
  // Lockdown freezes intrinsics shared by all files in the Bun test process.
  const result = Bun.spawnSync([
    process.execPath,
    "--preload",
    "./scripts/setup-tests.ts",
    "./src/lib/permissions/fixtures/locked-grants.ts",
  ], { "cwd": `${import.meta.dir}/../../..` });

  expect(result.exitCode, result.stderr.toString()).toBe(0);
});
