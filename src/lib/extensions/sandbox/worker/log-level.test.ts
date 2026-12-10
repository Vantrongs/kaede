import { expect, test } from "bun:test";

import { handleLoggingPermission } from "@/lib/permissions/atomic/logging.ts";

import { writeWorkerLog } from "../run-in-worker.ts";
import { WorkerSession } from "./session.ts";

test("Worker exposes and accepts the four SES log::write levels", async () => {
  const log = handleLoggingPermission({ "id": "extension", "scope": "write" }) as object;

  const levels = Object.keys(log).sort();
  const received: string[] = [];
  const worker = new Worker(new URL("runtime.ts", import.meta.url).href);
  const session = new WorkerSession(worker, async () => "", message => {
    if (message.kind === "log") {
      writeWorkerLog(message.level, "extension", message.messages);
      received.push(message.level);
    }
  }, () => {});

  try {
    expect(levels).toEqual(["debug", "error", "info", "warn"]);
    await session.start("extension", `(() => {
      const log = scopedThis["log::write"];
      for (const level of Object.keys(log).sort()) log[level]();
    })()`, ["log::write"]);
    expect(received).toEqual(levels);
  } finally {
    session.dispose();
  }
});

test.each(["trace", "__proto__", "constructor", "templates", "__debug-defined", "toString"])(
  "rejects Worker log level %s", level => {
    expect(() => writeWorkerLog(level, "extension", [])).toThrow("Invalid Worker log level");
  },
);
