import { createURLPolicy } from "ark-of-atrahasis/policies";
import { expect, test } from "bun:test";

import { buildExtensionURLPolicy, frameCSP, httpGetScopes } from "../ui-policy.ts";
import { WorkerRoots } from "./ui-roots.ts";
import { detach, type State } from "./ui-tree.ts";

test("GET grants scope every URL sink and serialize literal paths without CSP delimiters", () => {
  const path = "/art;, '%2F%";
  const scopes = httpGetScopes([
    "internet::http-get::https://cdn.example.com" + path,
    "internet::http-post::https://upload.example.com",
    "internet::http-get::https://asset.localhost",
    "internet::http-get::http://tauri.localhost",
  ]);
  const policy = buildExtensionURLPolicy(scopes);
  const urls = createURLPolicy(policy);
  const prefix = "https://cdn.example.com/art%3b%2c%20%27%2F%25";

  expect(scopes).toHaveLength(1);
  expect(frameCSP(scopes)).toContain("img-src " + prefix + " " + prefix + "/;");
  expect(frameCSP(["https://cdn.example.com/icons/"])).toContain("img-src https://cdn.example.com/icons/;");
  for (const sink of [
    "anchor.href", "image.src", "video.src", "video.poster", "audio.src", "source.src", "track.src",
  ] as const) {
    expect(policy.sinks[sink]?.allowedProtocols).toEqual(["https:"]);
    expect(urls.decide(sink, scopes[0] + "/file?q=1#test").allowed).toBe(true);
    expect(urls.decide(sink, scopes[0] + "?signature=" + "a".repeat(4096)).allowed).toBe(true);
    expect(urls.decide(sink, scopes[0] + "-other").allowed).toBe(false);
    expect(urls.decide(sink, scopes[0].replace("https:", "http:")).allowed).toBe(false);
  }
});

test("IPv6 GET scopes grant neither iframe CSP sources nor Ark UI URLs", () => {
  const url = "http://[::1]/image";
  const scopes = httpGetScopes(["internet::http-get::" + url]);

  expect(scopes).toEqual([]);
  expect(frameCSP(scopes)).toContain("img-src 'none'; media-src 'none'");
  const policy = createURLPolicy(buildExtensionURLPolicy(scopes));

  expect(policy.decide("image.src", url).allowed).toBe(false);
});

test("Worker root indexes release the last child of each mount and detached aliases", () => {
  const roots = new WorkerRoots;
  let id = 0;
  const create = (): State => ({ "id": ++id, "wrapper": {} });

  for (let index = 0; index < 50; index++) {
    const alias = String(index);
    const root = roots.open(alias, () => roots.mount(alias, create), create);

    roots.removed(root);
    detach(root);
  }
  roots.prune();
  expect(roots["aliases"].size).toBe(0);
  expect(roots["mounts"].size).toBe(0);
});
