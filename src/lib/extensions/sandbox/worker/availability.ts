import { WorkerSession } from "./session.ts";
import { supportsWorkerSandbox } from "./support.ts";

export function createSandboxWorker(): Worker {
  return new Worker(new URL("runtime.ts", import.meta.url), { "type": "module" });
}

let readiness: Promise<boolean> | undefined;

export async function canStartWorkerSandbox(): Promise<boolean> {
  if (!supportsWorkerSandbox()) return false;
  // Module support and worker-src policy also determine whether this bundle can execute.
  readiness ??= (async (): Promise<boolean> => {
    const probe = new WorkerSession(createSandboxWorker(), async () => "", () => {}, () => {});

    try {
      await probe.start("launcher", "({})", []);

      return true;
    } finally {
      probe.dispose();
    }
  })().catch(() => {
    readiness = undefined;

    return false;
  });

  return readiness;
}

export { supportsWorkerSandbox } from "./support.ts";
