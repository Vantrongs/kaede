import type { SafeDocument } from "ark-of-atrahasis";
import { expectTypeOf } from "bun:test";

import type { SandboxUIDocument } from "../types/kaede-lib";

// A plugin consumes the published declarations in a separate program from the launcher's globals.
expectTypeOf<SandboxUIDocument>().toEqualTypeOf<Omit<SafeDocument, "dispose">>();
