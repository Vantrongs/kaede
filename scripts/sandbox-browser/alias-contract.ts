import type { SafeContainerElement, SafeDocument } from "ark-of-atrahasis";

import { lockdownEnvironment } from "@/lib/extensions/sandbox/lockdown-environment.ts";
import { ExtensionUI } from "@/lib/extensions/sandbox/ui-root.ts";
import { handleUIPermission } from "@/lib/permissions/atomic/ui.ts";

export function launcherMountContract(): boolean {
  lockdownEnvironment();
  const fixture = document.createElement("section");

  fixture.id = "fallback-mount";
  document.body.append(fixture);
  try {
    const capability = handleUIPermission({ "id": "test", "scope": "basic" });
    const open = capability as (id: string) => SafeDocument;
    const first = open(fixture.id).getElement(fixture.id);
    const second = open(fixture.id).getElement(fixture.id);

    if (!first || first !== second) {
      throw new Error("Launcher capability lost its owned root on reopening");
    }
    if (document.querySelectorAll("#" + fixture.id).length !== 1) {
      throw new Error("Launcher capability duplicated the mount ID");
    }
  } finally {
    fixture.remove();
  }

  return true;
}

export async function aliasIndexContract(): Promise<boolean> {
  const lifetime = new AbortController;
  const ui = new ExtensionUI("indexes", lifetime.signal);

  try {
    for (let index = 0; index < 50; index++) {
      const alias = "temporary" + index;
      const gui = ui.document(alias);
      const root = gui.getElement(alias) as SafeContainerElement;
      const { appendChild } = root;

      appendChild(gui.createSpan());
      if (index % 2) root.dispose();
      else root.detach();
    }
    await Promise.resolve();
    const frame = document.querySelector("iframe")!.contentDocument!;

    return ui["aliases"].size === 0 && ui["mounts"].size === 0 &&
      frame.querySelectorAll("kaede-extension-root").length === 0;
  } finally {
    lifetime.abort();
  }
}
