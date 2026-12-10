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
import "ses";

import {
  createSafeDomain, type SafeContainerElement, type SafeDocument, type SafeDomain,
} from "ark-of-atrahasis";
import { getRealNode } from "ark-of-atrahasis/host";

import {
  createAliasRoot, type ExtensionUI, scopedDocument,
} from "@/lib/extensions/sandbox/ui-root.ts";
import { restrictUI } from "@/lib/extensions/sandbox/ui-scope.ts";
import { log } from "@/lib/logging/log.ts";

type LauncherMount = {
  "domain": SafeDomain; "mount": SafeDocument; "root": SafeContainerElement; "gui": SafeDocument;
};
const launcherMounts = new WeakMap<HTMLElement, LauncherMount>;

function launcherDocument(elementId: string): SafeDocument {
  const element = document.getElementById(elementId);

  if (!element) throw new Error("Extension UI mount unavailable");
  const existing = launcherMounts.get(element);

  if (existing && getRealNode(existing.domain, existing.root)?.isConnected &&
    existing.root.getId() === elementId) return existing.gui;
  const domain = existing?.domain ??
    createSafeDomain(element.ownerDocument, { "allowStylesheet": true });
  const mount = existing?.mount ?? domain.mount(element);
  const root = createAliasRoot(mount, elementId);
  const gui = scopedDocument(domain, mount, elementId, root, () => mount, () => mount);

  launcherMounts.set(element, { domain, mount, root, gui });

  return gui;
}

export function handleUIPermission({
  id,
  scope, ui,
}: {
  "id"   : string;
  "ui"?  : ExtensionUI;
  "scope": "basic" | "interactivity";
}): unknown {
  return (elementId: string): unknown => {
    const gui = ui ? ui.document(elementId) : launcherDocument(elementId);

    log.info(__PRE_BUNDLED_FILENAME__, `Created a safe DOM for '${id}' with '#${elementId}'`);

    return restrictUI(gui, scope === "interactivity");
  };
}
