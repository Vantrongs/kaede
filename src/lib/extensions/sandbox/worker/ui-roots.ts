import { findNode, type State } from "./ui-tree.ts";

export class WorkerRoots {
  private frame: State = { "id": 0, "wrapper": {} };
  private mounts = new Map<string, State>;
  private aliases = new Map<string, State>;

  private removedBranches = new Set<State>;
  private changedMounts = new Set<State>;

  removed(node: State): void {
    if (!node.parent) return;
    if (node.parent.mountAlias !== undefined) this.changedMounts.add(node.parent);
    if (node.alias !== undefined || node.children?.length) this.removedBranches.add(node);
  }

  forget(node: State): void {
    if (node.alias !== undefined && this.aliases.get(node.alias) === node) {
      this.aliases.delete(node.alias);
    }
  }

  prune(): void {
    for (const branch of this.removedBranches) {
      if (branch.disposed || this.connected(branch)) continue;
      const stack = [branch];

      while (stack.length > 0) {
        const node = stack.pop()!;

        this.forget(node);
        for (const child of node.children ?? []) stack.push(child);
      }
    }
    this.removedBranches.clear();
    for (const mount of this.changedMounts) this.releaseEmpty(mount);
    this.changedMounts.clear();
  }

  releaseEmpty(mount: State): void {
    const alias = mount.mountAlias!;

    if (!mount.children?.length && this.mounts.get(alias) === mount) this.mounts.delete(alias);
  }

  mount(alias: string, create: () => State): State {
    const existing = this.mounts.get(alias);

    if (existing) return existing;
    const mount = create();

    mount.mountAlias = alias;
    mount.parent = this.frame;
    this.mounts.set(alias, mount);

    return mount;
  }

  open(alias: string, getMount: () => State, create: () => State): State {
    const current = this.aliases.get(alias);

    if (current && this.connected(current)) return current;
    const mount = getMount();
    const root = create();

    root.alias = alias;
    root.parent = mount;
    (mount.children ??= []).push(root);
    this.aliases.set(alias, root);

    return root;
  }

  getElement(root: State, id: string): object | null {
    const alias = root.alias!;
    const mount = this.mounts.get(alias);

    if (this.connected(root)) {
      if (id === alias && root.values?.get("Id") === id) return root.wrapper;
      if (root.parent !== mount) {
        const child = findNode(root, id);

        if (child) return child;
      }
    }

    return mount ? findNode(mount, id) : null;
  }

  private connected(node: State): boolean {
    for (let parent = node.parent; parent; parent = parent.parent) {
      if (parent === this.frame) return true;
    }

    return false;
  }
}
