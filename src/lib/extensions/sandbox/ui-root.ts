import {
  createSafeDomain, type SafeContainerElement, type SafeDocument, type SafeDomain, type SafeElement,
} from "ark-of-atrahasis";
import { getRealNode } from "ark-of-atrahasis/host";

import { buildExtensionURLPolicy, frameCSP, httpGetScopes } from "./ui-policy.ts";

type Alias = { "mount": SafeDocument; "gui": SafeDocument; "root": SafeContainerElement };

export class ExtensionUI {
  private frame? : HTMLIFrameElement;
  private domain?: SafeDomain;
  private scopes : string[] = [];
  private aliases = new Map<string, Alias>;

  constructor(private id: string, private signal: AbortSignal) {
    signal.addEventListener("abort", () => {
      this.domain?.dispose();
      this.frame?.remove();
      this.frame = undefined;
      this.aliases.clear();
    }, { "once": true });
  }

  grantInternetScope(url: URL): void {
    const [scope] = httpGetScopes(["internet::http-get::" + url.href]);

    if (scope && !this.scopes.includes(scope)) this.setInternetScopes([...this.scopes, scope]);
  }

  setInternetScopes(scopes: string[]): void {
    this.domain?.setURLPolicy(buildExtensionURLPolicy(scopes));
    this.scopes = scopes;
  }

  getDomain(): SafeDomain {
    this.frameDocument();

    return this.domain!;
  }

  private frameDocument(): Document {
    if (this.signal.aborted) throw new Error("Extension UI disposed");
    if (!this.frame) {
      const mount = document.getElementById("__extension-loader__wrapper");

      if (!mount) throw new Error("Extension UI mount unavailable");
      const frame = document.createElement("iframe");

      frame.title = this.id;
      frame.style.cssText = "flex: none; max-width: 100%; max-height: 30vh";
      frame.sandbox.add("allow-same-origin");
      mount.append(frame);
      try {
        const document_ = frame.contentDocument!;
        const meta = document_.createElement("meta");

        meta.httpEquiv = "Content-Security-Policy";
        meta.content = frameCSP(this.scopes);
        document_.head.append(meta);
        this.domain = createSafeDomain(document_, {
          "allowFocus"     : false, "allowStylesheet": true,
          "urlPolicy"      : buildExtensionURLPolicy(this.scopes),
        });
        const preventNavigation = (event: Event): void => {
          if (event.composedPath().some(node => (node as Element).localName === "a")) {
            event.preventDefault();
          }
        };

        document_.addEventListener("click", preventNavigation, true);
        document_.addEventListener("auxclick", preventNavigation, true);
        this.frame = frame;
      } catch (error) {
        frame.remove();
        throw error;
      }
    }

    return this.frame.contentDocument!;
  }

  document(alias: string): SafeDocument {
    if (typeof alias !== "string") throw new TypeError("Expected root ID");
    const document_ = this.frameDocument();
    const existing = this.aliases.get(alias);

    if (existing && getRealNode(this.domain!, existing.root)?.isConnected) return existing.gui;
    let gui = existing?.mount;

    if (!gui) {
      const mount = document_.createElement("kaede-extension-root");

      mount.style.display = "block";
      document_.body.append(mount);
      gui = this.domain!.mount(mount);
    }
    const root = gui.createDiv();

    root.setId(alias);
    const { appendChild } = gui;

    appendChild(root);
    const mounted = gui;
    const scoped = {
      ...gui,
      "getElement": (id: string): SafeElement | null => {
        if (alias && id === alias && getRealNode(this.getDomain(), root)?.isConnected &&
          root.getId() === id) return root;

        return mounted.getElement(id);
      },
    };

    this.aliases.set(alias, { "mount": mounted, "gui": scoped, root });

    return scoped;
  }
}
