/**
 * A category hue's paint triple: the hue itself, a surface tint derived from
 * it, and the text guaranteed readable on that tint.
 *
 * `spendCategoryLine` already tells this story for the border: one hue was
 * doing two jobs — a 1px border when a chip is unpicked, and the fill behind
 * the label when picked — which forced every hue to be dark enough to read as
 * a hairline AND pale enough to carry dark text. That is why the shipped set
 * comes out pastel rather than expressive. This does the same split for a
 * surface: `hue` is untouched (still the donut arc and the picked fill),
 * `tint` is a card-level surface derived from it, and `onTint` is that surface's
 * own readable text.
 *
 * THE HUE ITSELF DOES NOT MOVE, for the same reason `spendCategoryLine`
 * preserves it: `SPEND_CATEGORY_HUES` records the pastels as light ON PURPOSE
 * — a picked chip puts near-black ink on its own colour, and the owner's "dark
 * purple" was pulled a step lighter for exactly that reason. Darkening `hue`
 * here would reverse that recorded decision.
 *
 * Derived rather than hand-kept, for the reason `SPEND_CATEGORY_HUES`'s own
 * comment gives: a table of thirty values "cannot quietly break" when a future
 * hue is added, because there would be nothing to add it to.
 */

import {
  contrastAgainst,
  leastDarkeningWhere,
  luminanceOf,
  parseHex,
  toHex,
} from "@mobile/spend/colourDarkening";

export type SpendCategoryPaint = {
  readonly hue: string;
  readonly tint: string;
  readonly onTint: string;
};

/** The two cards a tint gets mixed toward. See `colorPalettes.ts` `.card`. */
const LIGHT_CARD = [255, 255, 255]; // #FFFFFF
const DARK_CARD = [26, 31, 29]; // #1A1F1D

/**
 * How much of the hue survives the mix into its card.
 *
 * The two themes need very different weights, not just different cards: a
 * wash toward white can carry a generous helping of hue and still read as a
 * pale surface, but the same helping toward near-black would make the tint
 * itself glow. Light keeps enough hue that twelve categories stay tellable
 * apart on a white card — measured across the eight shipped chips and the
 * twelve custom colours `SPEND_CATEGORY_HUES` offers, the LARGEST raw
 * hue-vs-tint contrast at this weight is 2.8053:1 (#9B7EDB), so every hue's
 * `onTint` always needs deriving; none is already readable unaided.
 *
 * Dark is measured for margin, not for "clears the bar": `spendCategoryLine`
 * runs its own dark-side target 70% past its 3.05:1 floor (`DARK_TARGET =
 * 5.2`) precisely so nothing lives on the wire, and this does the same for a
 * 4.5:1 text floor. Sweeping the weight against all thirteen hues, the worst
 * case is #9B7EDB every time; it clears 5.0:1 only once the weight shrinks to
 * ~0.02, where the tint sits 2-4 RGB units from the plain card (`#1A1F1D`) in
 * every hue — e.g. #9B7EDB's tint is `#1C2020`. No weight gives both a 5.0:1
 * margin and a tint a viewer would call "visibly this category's colour"; the
 * near-black card leaves no room for both at once. This picks the margin: at
 * 0.02 the worst case is 5.0131:1 (#9B7EDB). Once a screen actually paints
 * `tint` in dark mode, that trade is worth revisiting with something to look
 * at rather than only numbers.
 */
const LIGHT_HUE_WEIGHT = 0.15;
const DARK_HUE_WEIGHT = 0.02;

/** WCAG 1.4.3 AA. `onTint` carries a label, so 4.5:1 rather than a border's 3:1. */
const TEXT_MINIMUM = 4.5;

function mixToward(rgb: readonly number[], card: readonly number[], hueWeight: number): number[] {
  return rgb.map((channel, index) => card[index] + (channel - card[index]) * hueWeight);
}

/**
 * The category paint triple for `hue` in the given theme.
 *
 * Returns the input for all three fields when `hue` cannot be parsed: a
 * member's own category can hold whatever the API let through, and one
 * unreadable colour must not take the whole set down with it.
 */
export function spendCategoryPaint(hue: string, isDark: boolean): SpendCategoryPaint {
  const rgb = parseHex(hue);
  if (!rgb) return { hue, tint: hue, onTint: hue };

  const card = isDark ? DARK_CARD : LIGHT_CARD;
  const hueWeight = isDark ? DARK_HUE_WEIGHT : LIGHT_HUE_WEIGHT;
  const tint = toHex(mixToward(rgb, card, hueWeight));
  // The tint's own hex, not the pre-floor mix: this is the exact surface a
  // consumer will paint, so `onTint` must be derived against the exact same
  // luminance a caller (or this file's test) would measure back from it.
  const tintLuminance = luminanceOf(parseHex(tint)!);

  // The hue is already legible on its own tint: dark-theme tints stay close to
  // the near-black card, so the (much lighter) pastel hue already clears the
  // bar without moving at all — exactly the effect `spendCategoryLine`
  // documents at 6.7:1-10.9:1 for the raw hues against that same card.
  if (contrastAgainst(rgb, tintLuminance) >= TEXT_MINIMUM) {
    return { hue, tint, onTint: hue };
  }

  // Otherwise darken the hue, the same move `brandMarkFill` makes against a
  // fixed white — here the fixed reference is the tint's own luminance.
  const onTint = toHex(
    leastDarkeningWhere(
      rgb,
      (candidate) => contrastAgainst(candidate, tintLuminance) >= TEXT_MINIMUM,
    ),
  );
  return { hue, tint, onTint };
}
