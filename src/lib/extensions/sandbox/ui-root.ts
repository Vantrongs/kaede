import {
  createSafeDomain, type SafeContainerElement, type SafeDocument, type SafeDomain, type SafeElement,
} from "ark-of-atrahasis";
import { getRealNode } from "ark-of-atrahasis/host";
import { requireString } from "ark-of-atrahasis/validators";

import { buildExtensionURLPolicy, frameCSP, httpGetScopes } from "./ui-policy.ts";

export function createAliasRoot(mount: SafeDocument, alias?: string): SafeContainerElement {
  const root = mount.createDiv();
  const { appendChild } = mount;

  if (alias !== undefined) root.setId(alias);
  appendChild(root);

  return root;
}

type Mount = { "element": HTMLElement; "document": SafeDocument };

export function scopedDocument(
  domain: SafeDomain, factories: SafeDocument, alias: string, root: SafeContainerElement,
  mount: () => SafeDocument, currentMount: () => SafeDocument | undefined,
  mountElements?: WeakMap<Element, SafeDocument>,
): SafeDocument {
  return {
    ...factories,
    appendChild(child): void {
      const { appendChild } = mount();

      appendChild(child);
    },
    "insertBefore": (child, reference) => mount().insertBefore(child, reference),
    removeChild(child): void {
      const { removeChild } = mount();

      removeChild(child);
    },
    "replaceChild": (child, reference) => mount().replaceChild(child, reference),
    "dispose"     : () => currentMount()?.dispose(),
    getElement(id: string): SafeElement | null {
      requireString(id);
      const realRoot = getRealNode(domain, root);

      if (alias && alias === id && realRoot?.isConnected) {
        const rootId = root.getId();

        if (rootId === id || (!mountElements && rootId === "")) return root;
      }
      const mounted = currentMount();
      const child = mounted?.getElement(id);

      if (child || !id || !mountElements || !realRoot?.isConnected) return child ?? null;
      for (let element = realRoot.parentElement; element; element = element.parentElement) {
        const enclosing = mountElements.get(element);

        if (!enclosing) continue;
        if (enclosing === mounted) break;
        const found = enclosing.getElement(id);

        return found && realRoot.contains(getRealNode(domain, found)!) ? found : null;
      }

      return null;
    },
  };
}

export class ExtensionUI {
  private frame?    : HTMLIFrameElement;
  private domain?   : SafeDomain;
  private scopes    : string[] = [];
  private aliases = new Map<string, SafeContainerElement>;
  private mounts = new Map<string, Mount>;
  private mountElements = new WeakMap<Element, SafeDocument>;
  private locations = new WeakMap<Node, string>;
  private factories?: SafeDocument;
  private observer? : MutationObserver;

  constructor(private id: string, private signal: AbortSignal) {
    signal.addEventListener("abort", () => {
      this.observer?.disconnect();
      this.domain?.dispose();
      this.factories = this.domain = this.observer = undefined;
      this.mounts.clear();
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

  private releaseMount(node: Node): void {
    const alias = this.locations.get(node);
    const mount = alias === undefined ? undefined : this.mounts.get(alias);

    if (mount?.element !== node || (node.isConnected && node.hasChildNodes())) return;
    mount.document.dispose();
    this.mountElements.delete(mount.element);
    mount.element.remove();
    this.mounts.delete(alias!);
  }

  private releaseAliases(branch: Node): void {
    if (this.aliases.size === 0 || branch.nodeType !== 1 || branch.isConnected) return;
    const elements = branch.ownerDocument!.createTreeWalker(branch, NodeFilter.SHOW_ELEMENT);
    let node: Node | null = branch;

    do {
      const alias = this.locations.get(node);
      const current = alias === undefined ? undefined : this.aliases.get(alias);

      if (current && !getRealNode(this.domain!, current)?.isConnected) this.aliases.delete(alias!);
      node = elements.nextNode();
    } while (node);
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
        this.factories = this.domain.mount(document_.body);
        this.observer = new MutationObserver(records => {
          for (const record of records) {
            if (record.target === document_.body) {
              for (const node of record.addedNodes) {
                if (node.isConnected) this.releaseMount(node);
              }
            }
            if (record.removedNodes.length === 0) continue;
            if (record.target.isConnected) this.releaseMount(record.target);
            for (const node of record.removedNodes) {
              this.releaseAliases(node);
              if (record.target === document_.body) this.releaseMount(node);
            }
          }
        });
        this.observer.observe(document_.body, { "childList": true, "subtree": true });
        this.frame = frame;
      } catch (error) {
        this.observer?.disconnect();
        this.domain?.dispose();
        this.factories = this.domain = this.observer = undefined;
        frame.remove();
        throw error;
      }
    }

    return this.frame.contentDocument!;
  }

  factoryDocument(): SafeDocument {
    this.frameDocument();

    return this.factories!;
  }

  mount(alias: string): SafeDocument {
    const current = this.mounts.get(alias);

    if (current) return current.document;
    const frame = this.frameDocument();
    const element = frame.createElement("kaede-extension-root");

    element.style.display = "block";
    frame.body.append(element);
    try {
      const document = this.domain!.mount(element);

      this.locations.set(element, alias);
      this.mountElements.set(element, document);
      this.mounts.set(alias, { element, document });

      return document;
    } catch (error) {
      element.remove();
      throw error;
    }
  }

  createRoot(alias: string): SafeContainerElement {
    return createAliasRoot(this.mount(alias), alias);
  }

  document(alias: string): SafeDocument {
    if (typeof alias !== "string") throw new TypeError("Expected root ID");
    const factories = this.factoryDocument();
    const domain = this.domain!;
    let root = this.aliases.get(alias);

    if (!root || !getRealNode(domain, root)?.isConnected) {
      root = this.createRoot(alias);
      this.locations.set(getRealNode(domain, root)!, alias);
      this.aliases.set(alias, root);
    }

    const mount = (): SafeDocument => this.mount(alias);
    const currentMount = (): SafeDocument | undefined => {
      this.frameDocument();

      return this.mounts.get(alias)?.document;
    };

    return scopedDocument(domain, factories, alias, root, mount, currentMount, this.mountElements);
  }
}
