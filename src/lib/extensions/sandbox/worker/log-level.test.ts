import { expect, test } from "bun:test";

import { writeWorkerLog } from "../run-in-worker.ts";

test.each(["__proto__", "constructor", "templates", "__debug-defined", "toString"])(
  "rejects Worker log level %s", level => {
    expect(() => writeWorkerLog(level, "extension", [])).toThrow("Invalid Worker log level");
  },
);
