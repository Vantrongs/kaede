import type { createURLPolicy, URLSink } from "ark-of-atrahasis/policies";
import {
  hasCssUrl, isButtonTypeAllowed, isInputTypeAllowed, isValidMimeType, requireBoolean,
  requireFiniteNumber, requireIntegerInRange, requireString,
} from "ark-of-atrahasis/validators";

import { failUI } from "./ui-error.ts";
import type { Methods } from "./ui-methods.ts";
import type { Primitive } from "./ui-protocol.ts";

const sourceSinks: Partial<Record<keyof typeof Methods, URLSink>> = {
  "SafeImageElement" : "image.src", "SafeVideoElement" : "video.src",
  "SafeAudioElement" : "audio.src",
  "SafeSourceElement": "source.src", "SafeTrackElement" : "track.src",
};
const flags = new Set(("Hidden Spellcheck Disabled Readonly Required Checked Multiple " +
  "Selected Controls Autoplay Loop Muted Open Default").split(" "));

export function setterValue(
  kind: keyof typeof Methods, property: string, value: unknown,
  urls: ReturnType<typeof createURLPolicy>,
): Primitive {
  let sink = sourceSinks[kind];

  if (property === "Href") sink = "anchor.href";
  else if (property === "Poster") sink = "video.poster";
  else if (property !== "Src") sink = undefined;

  if (sink) {
    const decision = urls.decide(sink, requireString(value));

    if (!decision.allowed) throw decision.error;

    return decision.url;
  }
  if (flags.has(property)) return requireBoolean(value);
  if ((kind === "SafeProgressElement" || kind === "SafeMeterElement") &&
    ["Value", "Min", "Max", "High", "Low", "Optimum"].includes(property)) {
    return requireFiniteNumber(value);
  }
  switch (property) {
    case "Colspan": { return requireIntegerInRange(value, 1, 1000); }
    case "Rowspan": { return requireIntegerInRange(value, 0, 65_534); }
    case "TabIndex": { return requireIntegerInRange(value, -2_147_483_648, 2_147_483_647); }
    case "Rows":
    case "Cols": { return requireIntegerInRange(value, 1, 2_147_483_647); }
    case "MinLength":
    case "MaxLength":
    case "Width":
    case "Height": { return requireIntegerInRange(value, 0, 2_147_483_647); }
    case "Autofocus": {
      if (value === false) return false;
      break;
    }
    case "Autocomplete": {
      if (value === "off") return value;
      break;
    }
    case "Type": {
      const valid = kind === "SafeButtonElement" ? isButtonTypeAllowed :
        (kind === "SafeInputElement" ? isInputTypeAllowed : isValidMimeType);

      if (valid(value)) return requireString(value);
      const tag = kind === "SafeButtonElement" ? "button" :
        (kind === "SafeInputElement" ? "input" : "source");

      failUI("INVALID_ARGUMENT", tag + ".type");
    }
    case "CSS": {
      const css = requireString(value);

      if (hasCssUrl(css)) failUI("URL_DENIED", "setCSS");

      return css;
    }
    default: { return requireString(value); }
  }
  failUI("INVALID_ARGUMENT", property.toLowerCase());
}
