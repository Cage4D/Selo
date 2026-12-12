import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const css = readFileSync(new URL("../src/palette.css", import.meta.url), "utf8");
const palette = Object.fromEntries(Array.from(css.matchAll(/--([\w-]+):\s*#([\da-f]{6});/gi), match => [match[1], match[2]]));

function luminance(name: string) {
  const [red, green, blue] = palette[name].match(/../g)!.map(hex => {
    const c = parseInt(hex, 16) / 255;
    return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
  });
  return .2126 * red + .7152 * green + .0722 * blue;
}

it.each([
  ["ink", "surface"], ["muted", "paper"], ["muted", "tint"],
  ["surface", "accent"], ["surface", "accent-hover"], ["accent-hover", "accent-soft"],
  ["call", "call-soft"], ["put", "put-soft"], ["warning", "warning-soft"],
  ["error", "surface"], ["success", "surface"], ["night-copy", "night"], ["night-link", "night"],
])("keeps normal text contrast at 4.5 to 1 or better for %s on %s", (text, background) => {
  const a = luminance(text), b = luminance(background);
  expect((Math.max(a, b) + .05) / (Math.min(a, b) + .05)).toBeGreaterThanOrEqual(4.5);
});
