import type { SafeURLPolicy, URLProtocol } from "ark-of-atrahasis/policies";

import { parsePermission } from "@/lib/permissions/parse-permission.ts";

export function httpGetScopes(grants: Iterable<string | false>): string[] {
  const scopes = new Set<string>;

  for (const raw of grants) {
    const permission = parsePermission(raw);

    if (permission?.base !== "internet" || permission.scope !== "http-get") continue;
    const { url } = permission;
    const host = url.hostname.replace(/\.$/u, "");

    if (host === "asset.localhost" || host === "tauri.localhost") continue;
    // CSP3 host-source cannot express a literal outside this grammar (including IPv6).
    if ((/^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.?$/iu).test(url.hostname)) scopes.add(url.href);
  }

  return [...scopes];
}

export function buildExtensionURLPolicy(scopes: readonly string[]): SafeURLPolicy {
  if (scopes.length === 0) return { "sinks": {} };
  const protocols = scopes.map(scope => new URL(scope).protocol as URLProtocol);
  const allowedProtocols = [...new Set(protocols)];
  const rule = {
    "allowedScopes"   : scopes, allowedProtocols, "allowCredentials": false,
    "maxLength"       : 65_536, "allowQuery"      : true, "allowFragment"   : true,
  };

  return { "sinks": {
    "anchor.href" : rule, "image.src"   : rule, "video.src"   : rule, "video.poster": rule,
    "audio.src"   : rule, "source.src"  : rule, "track.src"   : rule,
  } };
}

/*
 * CSP3 §3.3 fixes the policy at insertion: request media grants before opening UI.
 * §6.7.2.8 checks paths before redirects and continues checking hosts across redirects,
 * including http: to https: default-port upgrades on the same host.
 */
export function frameCSP(scopes: readonly string[]): string {
  const sources = scopes.flatMap(scope => {
    const url = new URL(scope);

    const path = url.pathname.replace(/%[\da-f]{2}|[^a-z\d/._~-]/giu, token => (
      token.length === 3 ? token : "%" + token.codePointAt(0)!.toString(16)
        .padStart(2, "0")
    ));
    const exact = url.origin + path;

    return path.endsWith("/") ? [exact] : [exact, exact + "/"];
  }).join(" ") || "'none'";

  return "default-src 'none'; style-src 'unsafe-inline'; font-src 'none'; connect-src 'none'; " +
    "frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; " +
    "img-src " + sources + "; media-src " + sources;
}
