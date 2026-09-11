/**
 * The fill behind a three-letter brand monogram.
 *
 * GoGoSpend draws two rows of marks it has no logo art for — the five Thai
 * banks, and the apps a member can move their history across from. The source
 * of both says these are stand-ins "until the real logo art arrives", and
 * deliberately not lookalikes: a member must never mistake one for the brand's
 * own mark.
 *
 * Stand-in is not the same as unfinished, though, and the two rows had drifted
 * into opposite treatments — banks were a solid brand fill carrying a white
 * mark, apps were a hardcoded white box carrying a coloured one. Side by side
 * on one screen that reads as two half-finished systems rather than one
 * decision. This is the single treatment both now use.
 *
 * The brand's own hue is kept wherever it can carry white, and darkened only as
 * far as it must otherwise — the same move `SPEND_BANKS` already documents,
 * where three of the five bank hues ship darkened for their letters alone. Most
 * hues are returned untouched; MeowJot's orange and Money Lover's green are the
 * two that move.
 *
 * (The bisection here is the same shape as `spendCategoryLine`'s. They are on
 * separate branches today and should collapse into one helper when those meet —
 * different questions, identical arithmetic.)
 */

/** WCAG 1.4.3 AA. The mark is text, so 4.5:1 rather than the 3:1 of a border. */
const WHITE_MINIMUM = 4.51;
const WHITE_LUMINANCE = 1;

const HEX = /^#([0-9a-f]{6})$/i;

function channelLuminance(channel: number): number {
  return channel <= 0.03928
    ? channel / 12.92
    : ((channel + 0.055) / 1.055) ** 2.4;
}

function luminanceOf(rgb: readonly number[]): number {
  const [r, g, b] = rgb.map((channel) => channelLuminance(channel / 255));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastWithWhite(rgb: readonly number[]): number {
  return (WHITE_LUMINANCE + 0.05) / (luminanceOf(rgb) + 0.05);
}

/**
 * FLOORS each channel rather than rounding it.
 *
 * The bisection converges on the contrast bar itself, and rounding a channel
 * up from there lands just under it — Money Lover's green came out at 4.493:1
 * against a 4.5 bar. Flooring can only darken, and darker can only raise
 * contrast against white, so the emitted colour is always on the safe side of
 * its own arithmetic.
 */
function toHex(rgb: readonly number[]): string {
  return `#${rgb
    .map((channel) =>
      Math.floor(Math.min(255, Math.max(0, channel)))
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`.toUpperCase();
}

/**
 * The tile fill for `hue` — the hue itself when white already reads on it.
 *
 * Returns the input untouched when it cannot be parsed: an app or bank entry
 * could carry anything, and one unreadable colour must not take the row down.
 */
export function brandMarkFill(hue: string): string {
  const match = HEX.exec(hue.trim());
  if (!match) return hue;
  const value = match[1];
  const rgb = [0, 2, 4].map((at) => parseInt(value.slice(at, at + 2), 16));

  if (contrastWithWhite(rgb) >= WHITE_MINIMUM) return hue;

  // Scale every channel toward black rather than blending toward grey, so a
  // darkened orange still reads as orange — the brand is the whole point.
  let low = 0;
  let high = 1;
  for (let step = 0; step < 24; step += 1) {
    const mid = (low + high) / 2;
    const candidate = rgb.map((channel) => channel * mid);
    if (contrastWithWhite(candidate) >= WHITE_MINIMUM) low = mid;
    else high = mid;
  }
  return toHex(rgb.map((channel) => channel * low));
}
