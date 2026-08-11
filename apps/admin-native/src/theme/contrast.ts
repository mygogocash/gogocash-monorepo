/**
 * WCAG 2.x contrast maths.
 *
 * This ships as source rather than living in a test helper because the colour
 * gate asserts ratios numerically (`src/__tests__/theme-contract.test.ts`). A
 * future "make the mint pop" edit then fails CI with a number instead of
 * shipping a 1.99:1 label.
 *
 * Alpha is composited before measuring. Several status tints in `palette.ts` are
 * `rgba(..., 0.16)` fills over a card, and the luminance of an unflattened
 * colour is the luminance of something nobody ever sees. The two copies of this
 * formula in `apps/app/src/__tests__` (toast-contrast, quest-tab-segmented) are
 * hex-only and cannot express that.
 */

export type Rgba = {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  /** 0..1 */
  readonly a: number;
};

const HEX_SHORT = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i;
const HEX_LONG = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i;
const HEX_ALPHA = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i;
const RGB_FN =
  /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/i;

export class UnparseableColorError extends Error {
  constructor(value: string) {
    super(`Cannot parse colour: ${JSON.stringify(value)}`);
    this.name = "UnparseableColorError";
  }
}

/**
 * Parse a hex or rgb()/rgba() string.
 *
 * Throws rather than falling back to black: a silent fallback would make the
 * gate report a passing ratio for a colour it never actually read.
 */
export function parseColor(value: string): Rgba {
  const raw = value.trim();

  if (raw === "transparent") {
    return { r: 0, g: 0, b: 0, a: 0 };
  }

  const short = HEX_SHORT.exec(raw);
  if (short) {
    return {
      r: Number.parseInt(`${short[1]}${short[1]}`, 16),
      g: Number.parseInt(`${short[2]}${short[2]}`, 16),
      b: Number.parseInt(`${short[3]}${short[3]}`, 16),
      a: 1,
    };
  }

  // Checked before HEX_LONG: an 8-digit value also contains a 6-digit prefix.
  const withAlpha = HEX_ALPHA.exec(raw);
  if (withAlpha) {
    return {
      r: Number.parseInt(withAlpha[1]!, 16),
      g: Number.parseInt(withAlpha[2]!, 16),
      b: Number.parseInt(withAlpha[3]!, 16),
      a: Number.parseInt(withAlpha[4]!, 16) / 255,
    };
  }

  const long = HEX_LONG.exec(raw);
  if (long) {
    return {
      r: Number.parseInt(long[1]!, 16),
      g: Number.parseInt(long[2]!, 16),
      b: Number.parseInt(long[3]!, 16),
      a: 1,
    };
  }

  const fn = RGB_FN.exec(raw);
  if (fn) {
    const alpha = fn[4] === undefined ? 1 : Number.parseFloat(fn[4]);
    return {
      r: Number.parseFloat(fn[1]!),
      g: Number.parseFloat(fn[2]!),
      b: Number.parseFloat(fn[3]!),
      a: Number.isFinite(alpha) ? alpha : 1,
    };
  }

  throw new UnparseableColorError(value);
}

/** Flatten `over` onto `under`. `under` is treated as opaque. */
export function composite(over: Rgba, under: Rgba): Rgba {
  if (over.a >= 1) {
    return { r: over.r, g: over.g, b: over.b, a: 1 };
  }
  return {
    r: over.r * over.a + under.r * (1 - over.a),
    g: over.g * over.a + under.g * (1 - over.a),
    b: over.b * over.a + under.b * (1 - over.a),
    a: 1,
  };
}

function channelLuminance(value255: number): number {
  const c = value255 / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance(color: Rgba): number {
  return (
    0.2126 * channelLuminance(color.r) +
    0.7152 * channelLuminance(color.g) +
    0.0722 * channelLuminance(color.b)
  );
}

/**
 * Contrast ratio between `foreground` and `background`, 1..21.
 *
 * A translucent foreground is composited onto the background first, so
 * `contrastRatio("rgba(0,204,153,0.16)", "#111827")` measures what renders.
 */
export function contrastRatio(foreground: string, background: string): number {
  const bg = parseColor(background);
  const fg = composite(parseColor(foreground), bg);
  const lighter = Math.max(relativeLuminance(fg), relativeLuminance(bg));
  const darker = Math.min(relativeLuminance(fg), relativeLuminance(bg));
  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * The opaque colour a translucent fill actually renders as, over `surface`.
 *
 * Needed because `contrastRatio` flattens a translucent FOREGROUND but cannot
 * know what a translucent BACKGROUND sits on. Measuring text against a raw
 * `rgba(239, 68, 68, 0.16)` compares it to full-strength red — a colour that
 * never appears on screen. Flatten the tint first, then measure:
 *
 *   contrastRatio(colors.dangerText, flatten(colors.dangerSoft, colors.card))
 */
export function flatten(color: string, surface: string): string {
  const result = composite(parseColor(color), parseColor(surface));
  const round = (n: number) => Math.round(n);
  return `rgb(${round(result.r)}, ${round(result.g)}, ${round(result.b)})`;
}

/** Rounded to 2dp, for readable assertion messages and docs tables. */
export function contrastRatioRounded(
  foreground: string,
  background: string,
): number {
  return Math.round(contrastRatio(foreground, background) * 100) / 100;
}

/** WCAG 1.4.3 AA: 4.5 for body text. */
export const AA_TEXT = 4.5;
/** WCAG 1.4.3 AA large text: >=24px, or >=19px bold. */
export const AA_LARGE_TEXT = 3;
/** WCAG 1.4.11: control boundaries, focus rings, chart marks. */
export const AA_NON_TEXT = 3;
