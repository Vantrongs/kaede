import type { SafeDocument } from "ark-of-atrahasis";

export const InteractiveFactories = [
  "createStyle",
  "createAnchor",
  "createCanvas",
  "createImage",
  "createVideo",
  "createAudio",
  "createSource",
  "createPicture",
  "createTrack",
] as const satisfies ReadonlyArray<keyof SafeDocument>;

export function restrictUI(gui: Omit<SafeDocument, "dispose">, interactive: boolean): unknown {
  const granted: Partial<Record<keyof SafeDocument, unknown>> = { ...gui };

  delete granted.dispose;
  if (!interactive) {
    for (const name of InteractiveFactories) {
      delete granted[name];
    }
  }

  return harden(granted);
}
