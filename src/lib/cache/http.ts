import { fetchDocument as fetch } from "@/lib/network/fetch-document.ts";

import type { Entry } from "./storage.ts";

export class NetworkError extends Error {}

export function abortReason(signal: AbortSignal): unknown {
  // Older WebViews expose the aborted flag without a reason.
  return "reason" in signal ? signal.reason : new DOMException("Request aborted", "AbortError");
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortReason(signal);
}

type Reply = {
  "requestTime" : number;
  "responseTime": number;
  "response"    : Response;
  "bytes"?      : Uint8Array<ArrayBuffer>;
};

async function readBody(response: Response, signal?: AbortSignal):
Promise<Uint8Array<ArrayBuffer>> {
  if (!signal || !response.body) {
    throwIfAborted(signal);
    const bytes = new Uint8Array(await response.arrayBuffer());

    throwIfAborted(signal);

    return bytes;
  }
  const reader = response.body.getReader();
  const abort = (): void => {
    void reader.cancel(abortReason(signal)).catch(() => {});
  };
  const chunks: Array<Uint8Array> = [];
  let length = 0;

  signal.addEventListener("abort", abort, { "once": true });
  try {
    if (signal.aborted) {
      abort();
      throw abortReason(signal);
    }
    while (true) {
      const { done, value } = await reader.read();

      throwIfAborted(signal);
      if (done) break;
      if (value.byteLength) {
        chunks.push(value);
        length += value.byteLength;
      }
    }
  } finally {
    signal.removeEventListener("abort", abort);
    reader.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;

  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return bytes;
}

export async function requestDocument(url: string, headers?: Headers, signal?: AbortSignal):
Promise<Reply> {
  throwIfAborted(signal);
  const requestTime = Date.now();
  let response: Response;

  try {
    response = await fetch(url, { headers, signal });
    if (signal?.aborted) {
      void response.body?.cancel().catch(() => {});
      throw abortReason(signal);
    }
    const responseTime = Date.now();

    if (response.status === 304) return { response, requestTime, responseTime };
    if (response.ok) {
      const bytes = await readBody(response, signal);

      return { response, bytes, requestTime, responseTime };
    }
  } catch (error) {
    throwIfAborted(signal);
    if (error && typeof error === "object" && "name" in error && error.name === "AbortError") {
      throw error;
    }
    throw new NetworkError(String(error), { "cause": error });
  }
  await response.body?.cancel();
  throw new Error(`HTTP ${response.status} fetching ${url}`);
}

export function freshness(
  { response, requestTime, responseTime }: Reply, fallback: number, previous?: Entry,
): Pick<Entry, "cacheControl" | "expires" | "freshUntil" | "fallbackTtl"> | undefined {
  const headers = response.headers;
  const date = Date.parse(headers.get("date") ?? "");
  const origin = Number.isFinite(date) ? date : responseTime;
  const cacheControl = headers.get("cache-control") ?? previous?.cacheControl;
  const expires = headers.get("expires") ?? previous?.expires;
  const fallbackTtl = previous?.fallbackTtl ?? fallback;
  const policy = { cacheControl, expires, fallbackTtl };
  const directives = (cacheControl ?? "").toLowerCase()
    .split(",")
    .map(part => part.trim());

  if (directives.includes("no-store")) return;
  if (directives.some(part => (/^no-cache(?:\s*=|$)/).test(part))) {
    return { ...policy, "freshUntil": 0 };
  }
  let lifetime = fallbackTtl;

  if (expires !== undefined) {
    const expiry = Date.parse(expires);

    lifetime = Number.isFinite(expiry) ? Math.max(0, expiry - origin) : 0;
  }

  for (const directive of directives) {
    const match = (/^max-age\s*=\s*(?:"(\d+)"|(\d+))$/).exec(directive);

    if (match) {
      lifetime = Math.min(Number.MAX_SAFE_INTEGER, Number(match[1] ?? match[2]) * 1000);
      break;
    }
  }
  const age = headers.get("age") ?? "";
  const ageMs = (/^\d+$/).test(age) ? Math.min(Number.MAX_SAFE_INTEGER, Number(age) * 1000) : 0;
  const delay = Math.max(0, responseTime - requestTime);
  const initialAge = Math.max(0, responseTime - origin, ageMs + delay);

  const deadline = Math.min(Number.MAX_SAFE_INTEGER, responseTime + (lifetime - initialAge));

  return { ...policy, "freshUntil": lifetime === 0 ? 0 : deadline };
}
