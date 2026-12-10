import { Type } from "typebox";

import type { GlobalStatesType } from "@/types/application/global-states.type.ts";

// Nested Type.Record schemas require external regex variables in the standalone validator.
const permissions = Type.Unsafe<GlobalStatesType["extensions"]["permissions"]>(Type.Object({}));

export const ExtensionsSchema = Type.Object({
  "list": Type.Array(
    Type.Object({
      "enabled": Type.Boolean(),
      "sha256" : Type.String(),
      "label"  : Type.String(),
    }),
  ),

  permissions,
  "enabled"                   : Type.Boolean(),
  "allowUnrestrictedUntrusted": Type.Boolean(),
  "showAppAfterExtensionsLoad": Type.Boolean(),
});
