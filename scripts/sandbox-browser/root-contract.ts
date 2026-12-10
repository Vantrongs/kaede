import { registerClick } from "@/lib/extensions/sandbox/worker/fixtures/register-click.ts";

import { sandbox } from "./launcher.ts";

const workload = `(() => {
  "use strict";
  const ui = scopedThis["ui::interactivity"];
  const gui = ui("app");
  const root = gui.getElement("app");
  const child = gui.createButton();
  child.setId("launcher");
  if ("dispose" in gui || "setScope" in gui.createTd()) throw Error("Host-only API exposed");
  const header = gui.createTh();
  header.setScope("row");
  header.setColspan(1000);
  header.setRowspan(65534);
  gui.createTd().setRowspan(0);
  gui.createTrack().setKind("subtitles");
  gui.createPicture().appendChild(gui.createSource());
  const sheet = gui.createStyle();
  const rule = "#launcher { outline-offset: 13px }";
  sheet.setCSS(rule);
  const invalid = (code, run) => {
    try { run(); } catch (error) {
      if (error.code === code) return;
      throw Error("Expected " + code + ", received " + error.code);
    }
    throw Error("Expected " + code);
  };
  invalid("URL_DENIED", () => sheet.setCSS("a { background-image: url(test.png) }"));
  if (sheet.getCSS() !== rule) throw Error("Rejected stylesheet replaced");
  invalid("INVALID_ARGUMENT", () => header.setColspan(0));
  invalid("INVALID_ARGUMENT", () => header.setRowspan(65535));
  invalid("POLICY_DENIED", () => child.focus());
  invalid("INVALID_ARGUMENT", () => child.setText({ toString() { throw Error("coerced"); } }));
  invalid("INVALID_ARGUMENT", () => child.setType(42));
  invalid("INVALID_ARGUMENT", () => gui.createHeading(9));
  invalid("INVALID_ARGUMENT", () => gui.createFormatting("script"));
  invalid("INVALID_ARGUMENT", () => gui.createList("wrong"));
  if (child.style.set("color", "url(bad)") || child.style.set("unknown", "1")) {
    throw Error("Style policy");
  }
  (${registerClick})(child, event => {
    if (!Object.isFrozen(event.target)) throw Error("Mutable event target");
    child.setText("retained");
  });
  child.onClick(() => child.setText("unexpected listener"));
  const link = gui.createAnchor();
  invalid("URL_DENIED", () => link.setHref("https://example.invalid/"));
  root.appendChild(link);
  root.appendChild(child);
  const group = gui.createDiv();
  root.appendChild(group);
  const nested = ui("nested").getElement("nested");
  group.appendChild(nested);
  if (ui("nested").getElement("nested").getId() !== "nested") throw Error("Moved alias lost");
  group.detach();
  const fresh = ui("nested").getElement("nested");
  fresh.setText("fresh");
  root.appendChild(nested);
  if (ui("nested").getElement("nested").getText() !== "fresh") throw Error("Stale alias won");
  fresh.dispose();
  const owner = ui("nested").getElement("nested");
  root.appendChild(owner);
  root.removeChild(owner);
  ui("nested").getElement("nested").setText("reopened");
  root.appendChild(owner);
  owner.dispose();
  nested.dispose();
  const scratch = gui.createSection();
  const expired = gui.createDiv();
  scratch.appendChild(expired);
  scratch.setText("replacement");
  invalid("NODE_DISPOSED", () => expired.getText());
  child.setText("hello");
  child.setTitle("hello");
  child.setData("coerced", "hello");
  child.setTabIndex(7);
})()`;

export async function rootContract(): Promise<boolean> {
  const launcher = document.getElementById("launcher")!;
  const launcherOffset = getComputedStyle(launcher).outlineOffset;

  for (const mode of ["ses", "worker"]) {
    const api = await sandbox(mode, workload);

    try {
      const document_ = document.querySelector("iframe")!.contentDocument!;
      const link = document_.querySelector("a")!;
      const click = new MouseEvent("click", { "bubbles": true, "cancelable": true });

      if (link.dispatchEvent(click)) throw new Error("Frame navigation allowed");
      const button = document_.querySelector("button")!;

      if (button.textContent !== "hello" || button.title !== "hello" ||
        button.dataset.coerced !== "hello" || button.tabIndex !== 7 ||
        getComputedStyle(button).outlineOffset !== "13px" ||
        getComputedStyle(launcher).outlineOffset !== launcherOffset) {
        throw new Error(mode + " lost a node, attribute or scoped stylesheet");
      }
      if (button.dispatchEvent(new MouseEvent("click", { "bubbles": true, "cancelable": true }))) {
        throw new Error("Declarative cancellation failed");
      }
      await api.enable();
      if (button.textContent !== "retained" ||
        document_.getElementById("nested")?.textContent !== "reopened") {
        throw new Error("Detached child or reopened alias missing");
      }
    } finally {
      api.dispose();
    }
  }

  return true;
}
