import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * The colour a redesign element draws in each theme, worked out from its class
 * list and tokens.json, for contrast tests (#5705).
 *
 * happy-dom loads no stylesheet, so `getComputedStyle` cannot say what an
 * element looks like in dark mode (see `scripts/check-dark-pairs.mjs`). The
 * class list can: in dark, a `dark:` class wins over its plain twin (Tailwind
 * writes variants after plain utilities, at the same specificity), and every
 * `ggc` colour has a light and a dark value in tokens.json, which
 * `ggcTokens.css.test.ts` pins to globals.css. A raw hex with no `dark:` twin
 * keeps its light value in dark, which is the residue these tests catch.
 *
 * It reads the three forms the redesign writes: `bg-ggc-info`, `bg-[#EAF0FB]`
 * and `border-[color-mix(in_srgb,var(--color-ggc-danger)_60%,var(--color-ggc-surface))]`.
 * Anything else that names a colour throws, so a test cannot pass on a class
 * it did not understand. The browser check in the PR is the proof in a real
 * stylesheet; this keeps each fix pinned.
 */

export type Theme = "light" | "dark";
type Part = "bg" | "border" | "text";

type ColourToken = { name: string; value: Record<Theme, string> };

const tokensPath = resolve(
  __dirname,
  "../../../../../docs/design/admin-redesign/canvas/project/ds/ggcadmin/tokens.json",
);
const COLOURS = new Map(
  (
    JSON.parse(readFileSync(tokensPath, "utf8")) as {
      color: { tokens: ColourToken[] };
    }
  ).color.tokens.map((t) => [t.name, t.value]),
);

const HEX = /^#[0-9a-f]{6}$/;

/** A ggc colour's value in a theme, following tokens.json's `{alias}` form. */
export function ggcColour(name: string, theme: Theme): string {
  const value = COLOURS.get(name)?.[theme];
  if (!value) throw new Error(`no ggc colour "${name}" in tokens.json`);
  const alias = /^\{([a-z-]+)\}$/.exec(value);
  if (alias) return ggcColour(alias[1], theme);
  const hex = value.toLowerCase();
  if (!HEX.test(hex)) throw new Error(`ggc colour "${name}" is not #rrggbb`);
  return hex;
}

const channels = (hex: string) =>
  [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));

/** CSS `color-mix(in srgb, a p%, b)`: each channel blended, then rounded. */
function mixSrgb(a: string, b: string, share: number): string {
  const [ca, cb] = [channels(a), channels(b)];
  return `#${ca
    .map((x, i) => Math.round(share * x + (1 - share) * cb[i]))
    .map((n) => n.toString(16).padStart(2, "0"))
    .join("")}`;
}

const MIX =
  /^\[color-mix\(in_srgb,var\(--color-ggc-([a-z-]+)\)_(\d+)%,var\(--color-ggc-([a-z-]+)\)\)\]$/;

/**
 * The colour one class value names (what follows `bg-`, `border-` or
 * `text-`), or null when the value is not a colour (`border-2`, `text-ggc-body`).
 */
function colourOf(value: string, theme: Theme): string | null {
  if (value.startsWith("ggc-")) {
    const name = value.slice(4);
    if (!COLOURS.has(name)) {
      if (name.includes("/")) {
        throw new Error(`cannot read the alpha in "${value}"`);
      }
      return null;
    }
    return ggcColour(name, theme);
  }
  const hex = /^\[(#[0-9a-fA-F]{6})\]$/.exec(value);
  if (hex) return hex[1].toLowerCase();
  const mix = MIX.exec(value);
  if (mix) {
    return mixSrgb(
      ggcColour(mix[1], theme),
      ggcColour(mix[3], theme),
      Number(mix[2]) / 100,
    );
  }
  if (value.startsWith("[")) throw new Error(`cannot read "${value}"`);
  return null;
}

/**
 * The colour an element's `bg`, `border` or `text` classes draw in a theme. In
 * dark a `dark:` class wins; any other variant (`hover:`, `disabled:`) is a
 * state, not the resting look, and is skipped. Two colours for one part at the
 * same level throw, since the stylesheet's order would then decide.
 */
export function drawnColour(
  element: Element,
  part: Part,
  theme: Theme,
): string {
  const classes = (element.getAttribute("class") ?? "").split(/\s+/);
  const pick = (prefix: string) => {
    const found = classes
      .filter((c) => c.startsWith(`${prefix}${part}-`))
      .map((c) => colourOf(c.slice(prefix.length + part.length + 1), theme))
      .filter((c): c is string => c !== null);
    if (found.length > 1) {
      throw new Error(`${prefix}${part}: more than one colour (${found})`);
    }
    return found[0] ?? null;
  };
  const colour = (theme === "dark" ? pick("dark:") : null) ?? pick("");
  if (!colour) throw new Error(`no ${part} colour in "${classes.join(" ")}"`);
  return colour;
}

const linear = (channel: number) => {
  const c = channel / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};

/** WCAG 2 relative luminance of a #rrggbb colour. */
export function luminance(hex: string): number {
  const [r, g, b] = channels(hex).map(linear);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2 contrast ratio of two #rrggbb colours, 1 to 21. */
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
