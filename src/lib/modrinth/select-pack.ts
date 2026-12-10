import { onScopeDispose, type Ref, ref } from "vue";

import { createRequestId } from "@/lib/network/create-request-id.ts";
import { HttpBackend } from "@/lib/network/http-backend.ts";
import { invokeCancellable } from "@/lib/network/invoke-cancellable.ts";
import type { MrpackSummaryType } from "@/types/modrinth/mrpack.type.ts";

import type { fetchVersion } from "./fetch-version.ts";

type Files = Awaited<ReturnType<typeof fetchVersion>>[number]["files"];
type Pack = { "manifest": MrpackSummaryType; "path": string };

export type PackFile = {
  "url"   : string;
  "hashes": { "sha512": string; "sha1": string };
  "size"  : number;
};

function selectFile(files: Files): PackFile {
  const file = files.find(candidate => candidate.primary) ?? files[0];

  if (!file) throw new Error("Version has no .mrpack file");
  if (!file.filename?.toLowerCase().endsWith(".mrpack")) {
    throw new Error("The primary file must be a .mrpack archive");
  }
  if (!file.url || file.size === undefined || !Number.isSafeInteger(file.size) || file.size < 0
    || !file.hashes?.sha1 || !file.hashes.sha512) {
    throw new Error("Missing modpack URL, size or hashes");
  }

  return { "url": file.url, "hashes": file.hashes, "size": file.size };
}

export function usePackSelection(apply: (pack: Pack) => void): {
  "pending": Ref<string | undefined>;
  "failure": Ref<string>;
  "select" : (files: Files) => Promise<void>;
  "stop"   : () => void;
} {
  const pending = ref<string>();
  let controller: AbortController | undefined;
  const failure = ref("");
  const stop = (): void => {
    pending.value = undefined;
    controller?.abort();
    controller = undefined;
  };
  const select = async (files: Files): Promise<void> => {
    let cancelId: string | undefined;
    const current = (): boolean => pending.value === cancelId;

    try {
      stop();
      failure.value = "";
      cancelId = createRequestId();
      pending.value = cancelId;
      const file = selectFile(files);

      controller = new AbortController;
      const { signal } = controller;
      let result: Pack;

      if (HttpBackend.current === "tauri") {
        result = await invokeCancellable<Pack>(
          "download_mrpack", { cancelId, file }, cancelId, signal, error => {
            if (current()) failure.value = String(error);
          },
        );
      } else {
        const { downloadPreviewPack } = await import("./preview-pack.ts");

        result = await downloadPreviewPack(file, signal);
      }

      if (current()) {
        apply(result);
      }
    } catch (error) {
      if (current()) failure.value = String(error);
    } finally {
      if (current()) {
        pending.value = undefined;
        controller = undefined;
      }
    }
  };

  onScopeDispose(stop);

  return { pending, failure, select, stop };
}
