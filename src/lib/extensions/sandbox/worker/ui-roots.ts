import type { State } from "./ui-tree.ts";

export class WorkerRoots {
  private frame: State = { "id": 0, "mount": 0, "wrapper": {} };
  private mounts = new Map<string, State>;
  private aliases = new Map<string, State>;

  mount(alias: string, create: () => State): State {
    const existing = this.mounts.get(alias);

    if (existing) return existing;
    const mount = create();

    mount.parent = this.frame;
    this.mounts.set(alias, mount);

    return mount;
  }

  open(alias: string, mount: State, create: () => State): State {
    const current = this.aliases.get(alias);

    if (current && this.connected(current)) return current;
    const root = create();

    root.parent = mount;
    (mount.children ??= []).push(root);
    this.aliases.set(alias, root);

    return root;
  }

  connected(node: State): boolean {
    for (let parent = node.parent; parent; parent = parent.parent) {
      if (parent === this.frame) return true;
    }

    return false;
  }
}
