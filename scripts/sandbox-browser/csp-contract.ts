import { writeGrant } from "@/lib/permissions/grant-store.ts";
import { artifactGrantKey } from "@/lib/permissions/request-permissions.ts";
import { globalStates } from "@/states/global.ts";
import type { PermissionType } from "@/types/extensions/permission.type.ts";

import { artifact, runSandbox } from "./launcher.ts";

export async function cspContract(mode: string, setting: string, origin: string): Promise<string> {
  const scope = origin + "/allowed";
  const get = `internet::http-get::${scope}` as PermissionType;
  const permissions: PermissionType[] = ["ui::basic", "ui::interactivity"];
  const dynamic = setting.startsWith("dynamic");
  const authorized = setting === "get" || dynamic;
  const browserAllowed = setting === "get" || setting === "dynamic-before";

  if (setting === "get") permissions.push(get);
  if (setting === "post") permissions.push(`internet::http-post::${scope}` as PermissionType);
  const extension = await artifact(`(() => {
    const open = () => scopedThis["ui::interactivity"]("app");
    let gui = ${setting === "dynamic-after" ? "open()" : "undefined"};
    let image = gui?.createImage();
    const denied = (image, url) => {
      try { image.setSrc(url); } catch (error) {
        if (error.code === "URL_DENIED") return;
        throw error;
      }
      throw Error("Ark accepted " + url);
    };
    return { async enable() {
      ${setting === "dynamic-same-turn" ? "gui = open(); image = gui.createImage();" : ""}
      if (image) denied(image, ${JSON.stringify(scope)} + "/pixel.png");
      ${dynamic ? `await requestPermissions([${JSON.stringify(get)}]);` : ""}
      gui ??= open();
      image ??= gui.createImage();
      const basic = scopedThis["ui::basic"]("basic");
      if ("dispose" in gui || "createTrack" in basic || "createPicture" in basic) {
        throw Error("Guest surface");
      }
      denied(image, ${JSON.stringify(origin)} + "/allowed-other/pixel.png");
      denied(image, ${JSON.stringify(origin)} + "/blocked/pixel.png");
      const url = ${JSON.stringify(scope)} + "/pixel.png";
      if (${authorized}) image.setSrc(url);
      else denied(image, url);
      gui.appendChild(image);
    }};
  })()`, permissions);

  if (dynamic) {
    writeGrant(globalStates.extensions, artifactGrantKey(extension.artifactSha256), get, true);
  }
  const api = await runSandbox(mode, extension);

  try {
    await api.enable();
    const document_ = document.querySelector("iframe")!.contentDocument!;
    const selector = "head > meta[http-equiv='Content-Security-Policy']";
    const policy = document_.querySelector<HTMLMetaElement>(selector)!.content;
    const sources = browserAllowed ? scope + " " + scope + "/" : "'none'";

    if (!policy.includes("img-src " + sources + "; media-src " + sources)) throw new Error(policy);
    if (authorized) {
      const guest = document_.querySelector("img")!;

      await guest.decode().catch(error => {
        if (browserAllowed) throw error;
      });
      if (!guest.complete || guest.naturalWidth !== (browserAllowed ? 1 : 0)) {
        throw new Error("Guest image result");
      }
    }
    const blocked = browserAllowed
      ? ["/allowed-other/pixel.png", "/blocked/pixel.png"] : ["/allowed/pixel.png"];

    for (const path of blocked) {
      const raw = document_.createElement("img");
      const violation = new Promise<void>(resolve => {
        const listener = (event: SecurityPolicyViolationEvent): void => {
          if (event.effectiveDirective === "img-src") {
            document_.removeEventListener("securitypolicyviolation", listener);
            resolve();
          }
        };

        document_.addEventListener("securitypolicyviolation", listener);
      });

      raw.src = origin + path + "?raw";
      document_.body.append(raw);
      await Promise.all([violation, raw.decode().then(() => {
        throw new Error("Raw image loaded");
      }, () => {})]);
    }

    return policy;
  } finally {
    api.dispose();
  }
}
