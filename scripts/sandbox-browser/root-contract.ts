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
  const cell = gui.createTd();
  cell.setRowspan(0);
  root.appendChild(header);
  root.appendChild(cell);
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
  const expectError = (code, operation, run) => {
    try { run(); } catch (error) {
      if (error.code === code && error.operation === operation) return;
      throw Error("Expected " + code + "/" + operation +
        ", received " + error.code + "/" + error.operation);
    }
    throw Error("Expected " + code + "/" + operation);
  };
  const input = gui.createInput();
  for (const [operation, run] of [
    ["input.type", () => input.setType("invalid")],
    ["button.type", () => child.setType(42)],
    ["source.type", () => gui.createSource().setType(42)],
    ["autofocus", () => input.setAutofocus(true)],
    ["autocomplete", () => input.setAutocomplete("on")],
    ["aria", () => input.getAria("bad key")],
    ["data", () => input.setData("bad key", "value")],
  ]) expectError("INVALID_ARGUMENT", operation, run);
  expectError("INVALID_ARGUMENT", "listener options", () =>
    input.onInput(() => {}, new Proxy({}, { ownKeys() { throw Error("options"); } })));
  expectError("NODE_DISPOSED", "node", () => input.onInput(() => {}, new Proxy({}, {
    ownKeys() { input.dispose(); return []; }
  })));
  expectError("NODE_DISPOSED", "node", () => input.addEventListener("unsupported", () => {}));
  const { setText, dispose } = gui.createSpan();
  setText("extracted");
  dispose();
  expectError("NODE_DISPOSED", "node", () => setText("expired"));
  const text = gui.createTextNode("old");
  const { setText: changeText, dispose: dropText } = text;
  changeText("new");
  if (text.getText() !== "new") throw Error("Extracted text setter");
  dropText();
  const tempSheet = gui.createStyle();
  const { setCSS, dispose: dropSheet } = tempSheet;
  setCSS("span { color: red }");
  dropSheet();
  expectError("NODE_DISPOSED", "stylesheet", () => tempSheet.getCSS());
  for (const mutate of [
    () => root.appendChild(sheet), () => root.removeChild(sheet),
    () => root.insertBefore(sheet, header), () => root.insertBefore(header, sheet),
    () => root.replaceChild(sheet, header), () => root.replaceChild(header, sheet),
  ]) expectError("CROSS_OWNER_NODE", "child", mutate);
  const outputParent = gui.createDiv();
  const output = gui.createOutput();
  outputParent.appendChild(output);
  root.appendChild(outputParent);
  const original = gui.createTextNode("original");
  output.appendChild(original);
  const sameText = expected => {
    const values = [output.getValue(), output.getText(), outputParent.getText()];
    if (values.some(text => text !== expected)) {
      throw Error("Output text mismatch: " + expected);
    }
  };
  output.setValue("value");
  sameText("value");
  expectError("NODE_DISPOSED", "node", () => original.getText());
  output.setText("text");
  sameText("text");
  output.appendChild(gui.createTextNode(" node"));
  sameText("text node");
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
  const panelDoc = ui("panel");
  const panel = panelDoc.getElement("panel");
  const panelChild = panelDoc.createSpan();
  panelChild.setId("panel-child");
  panel.appendChild(panelChild);
  root.appendChild(panel);
  const checkPanel = () => {
    for (const doc of [panelDoc, ui("panel")]) {
      if (doc.getElement("panel-child") !== panelChild || doc.getElement("launcher") !== null) {
        throw Error("Moved panel lookup escaped or lost its subtree");
      }
    }
  };
  checkPanel();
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
  const remove = child.addEventListener("input", () => {}, {
    preventDefault: true,
  });
  const retained = ui("retained");
  const detached = retained.getElement("retained");
  const retainedSheet = retained.createStyle();
  detached.setText("still live");
  detached.detach();
  for (let i = 0; i < 50; i++) {
    const doc = ui("temporary" + i);
    const node = doc.getElement("temporary" + i);
    node.appendChild(doc.createParagraph());
    if (i % 2) node.dispose(); else node.detach();
  }
  return {
    enable() {
      checkPanel();
      remove();
      retainedSheet.setCSS("output { color: green }");
      const sibling = retained.createSpan();
      sibling.setId("sibling");
      retained.appendChild(sibling);
      const reopened = ui("retained");
      if (reopened.getElement("sibling") !== sibling) throw Error("Lost older mount contents");
      const replacement = reopened.getElement("retained");
      replacement.setId("replacement");
      retained.appendChild(detached);
      if (retained.getElement("retained") !== detached || detached.getText() !== "still live" ||
        retained.getElement("replacement") !== replacement) throw Error("Retained facade");
      retained.appendChild(retained.createDiv());
    }
  };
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

      if (document_.querySelectorAll("kaede-extension-root:empty").length > 0 ||
        document_.querySelector("th")?.getAttribute("colspan") !== "1000" ||
        document_.querySelector("th")?.getAttribute("rowspan") !== "65534" ||
        document_.querySelector("td")?.getAttribute("rowspan") !== "0" ||
        document_.querySelector("output")?.value !== "text node") {
        throw new Error(mode + " retained an empty mount or lost a committed cell/output value");
      }
      if (button.dispatchEvent(new Event("input", { "cancelable": true }))) {
        throw new Error("Connected listener did not cancel before removal");
      }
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
      const input = new Event("input", { "cancelable": true });

      if (!button.isConnected || !button.dispatchEvent(input)) {
        throw new Error("Listener survived removal on a connected button");
      }
      if (document_.querySelector("#retained")?.textContent !== "still live" ||
        button.textContent !== "retained" ||
        document_.getElementById("nested")?.textContent !== "reopened") {
        throw new Error("Detached child or reopened alias missing");
      }
    } finally {
      api.dispose();
    }
  }

  return true;
}
