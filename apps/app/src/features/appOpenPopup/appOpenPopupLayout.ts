import { mobileShellLayout } from "@mobile/design/webDesignParity";
import { motion } from "@mobile/theme/motion";
import { spacing } from "@mobile/theme/tokens";

/**
 * How big the app-open popup card is, given the artwork it holds.
 *
 * ## The rule
 *
 * The card takes the SHAPE OF THE ARTWORK. On mobile the artwork keeps the
 * full slot width and only the height moves — the owner's requirement, 9 Sep
 * 2026: "for mobile version keep the image width the same, but flexible
 * height". Desktop follows the same rule under its own width cap.
 *
 * Both exceptions exist to protect the close control, because a popup a user
 * cannot close is a trap:
 *
 * - Artwork TALLER than the slot (past roughly 1 wide to 2.3 tall on a phone)
 *   narrows, because the alternative is a card that runs off the screen and
 *   takes the close control with it. No promo shape in normal use reaches that
 *   point; 9:16 story artwork still keeps its full width.
 * - Artwork so wide that the card would be shorter than the close button,
 *   which `overflow: "hidden"` would then clip in half. The height floors at
 *   the button's own footprint and the artwork letterboxes inside that band.
 *   On mobile that footprint is 34pt, so it takes artwork past about 10:1 —
 *   a 728x90 leaderboard still sits flush on all four sides.
 *
 * ## Why the vertical reserve is not just a margin
 *
 * The card is centred, so reserving R at both ends puts its top at no less
 * than R. On desktop the header (`desktopHeaderHeight`, zIndex 120) paints
 * ABOVE the popup overlay (zIndex 110), so R must clear the header or a tall
 * card hides its own close button underneath it. Mobile reserves `spacing.xl`
 * for the status bar / notch band.
 *
 * ## Before the artwork is measured
 *
 * `imageRatio: null` means the image has not reported its pixels yet (the
 * expo-image `onLoad` event is the only source, and it lands after first
 * paint). That case returns the shape the popup shipped with — 3:4 mobile,
 * 16:9 desktop — so the card is never blank, never full-screen, and never
 * has to fade a surface in. When the real ratio lands the box tightens onto
 * the artwork; because `contentFit="contain"` already drew the artwork at
 * exactly that rect, and both boxes share a centre, the artwork itself does
 * not move.
 */

/** Card width cap below `desktopBreakpoint`. */
export const APP_OPEN_POPUP_MAX_WIDTH_MOBILE = 520;
/** Card width cap at or above `desktopBreakpoint`. */
export const APP_OPEN_POPUP_MAX_WIDTH_DESKTOP = 880;

/** Close control inset from the card's top-right corner. */
export const APP_OPEN_POPUP_CLOSE_INSET = 12;

/**
 * The close control, per tier.
 *
 * Owner, 9 Sep 2026: on mobile the glyph is 14x14 and the button around it
 * hugs that glyph with a 4pt gap — 22x22, a badge rather than a pill. Desktop
 * keeps the 44pt control it already had; the ask was mobile-only.
 *
 * A 22pt button is under the locked 44pt tap target, so the mobile control
 * buys the difference back in `hitSlop`: 22 + 2*11 = 44pt of touchable area
 * around 22pt of drawn area.
 */
const CLOSE_CONTROL = {
  desktop: { glyph: 18, lineHeight: 20, size: 44 },
  /** 14 glyph + a 4 gap on each side. */
  mobile: { glyph: 14, lineHeight: 14, size: 14 + 4 * 2 },
} as const;

/** The locked minimum touchable area, bought back with `hitSlop`. */
const MIN_TAP_TARGET = 44;
/** What the control already carried. Desktop keeps it rather than losing reach. */
const LEGACY_HIT_SLOP = 10;

export interface AppOpenPopupCloseControl {
  /** Glyph font size — the drawn box is `glyph` by `lineHeight`. */
  glyph: number;
  /** Padding that lifts the touchable area back to the locked 44pt. */
  hitSlop: number;
  /** Inset from the card's top-right corner. */
  inset: number;
  lineHeight: number;
  /** Drawn button diameter. */
  size: number;
}

/** How the close control is drawn on this viewport. */
export function appOpenPopupCloseControl(
  viewportWidth: number,
): AppOpenPopupCloseControl {
  const tier =
    viewportWidth >= mobileShellLayout.desktopBreakpoint
      ? CLOSE_CONTROL.desktop
      : CLOSE_CONTROL.mobile;
  return {
    glyph: tier.glyph,
    hitSlop: Math.max(
      LEGACY_HIT_SLOP,
      Math.round((MIN_TAP_TARGET - tier.size) / 2),
    ),
    inset: APP_OPEN_POPUP_CLOSE_INSET,
    lineHeight: tier.lineHeight,
    size: tier.size,
  };
}

/**
 * Card height below which the close control would be clipped by the card.
 *
 * This floor is the ONLY thing that ever puts space between the artwork and
 * the card's edge — the owner's rule is the artwork touching all four sides.
 * With the mobile control down to 22pt the floor is 34pt, which a phone-width
 * card only reaches past about 10:1; a 728x90 leaderboard still sits flush.
 */
function closeControlFootprint(viewportWidth: number): number {
  const control = appOpenPopupCloseControl(viewportWidth);
  return control.inset + control.size;
}

/** Shape used until the artwork reports its own — what the popup shipped with. */
const FALLBACK_RATIO_MOBILE = 3 / 4;
const FALLBACK_RATIO_DESKTOP = 16 / 9;

function isUsableRatio(ratio: number | null | undefined): ratio is number {
  return typeof ratio === "number" && Number.isFinite(ratio) && ratio > 0;
}

/**
 * Width-over-height from an expo-image `onLoad` payload, or `null` when the
 * payload cannot be trusted.
 *
 * expo-image 57 hands the load data over FLAT (`event.source.width`), on web
 * and native alike — there is no `nativeEvent` wrapper on web. Web fills these
 * from the `<img>`'s `naturalWidth`/`naturalHeight`, which are `0` for an SVG
 * with no intrinsic size, so the zero guard is load-bearing rather than
 * defensive: `1080 / 0` would flow straight into a style height as `Infinity`.
 */
export function appOpenPopupImageRatio(event: unknown): number | null {
  const source = (event as { source?: unknown } | null | undefined)?.source as
    { height?: unknown; width?: unknown } | null | undefined;
  const height = source?.height;
  const width = source?.width;
  if (typeof height !== "number" || typeof width !== "number") {
    return null;
  }
  if (!Number.isFinite(height) || !Number.isFinite(width)) {
    return null;
  }
  if (height <= 0 || width <= 0) {
    return null;
  }
  return width / height;
}

/**
 * Card size in points for this viewport and this artwork shape.
 *
 * Both sides are clamped at zero: `useWindowDimensions()` reports `0 x 0`
 * under the render-test DOM and momentarily during an orientation change, and
 * a negative width would otherwise reach a style prop.
 */
export function appOpenPopupCardFrame({
  imageRatio,
  viewportHeight,
  viewportWidth,
}: {
  imageRatio: number | null;
  viewportHeight: number;
  viewportWidth: number;
}): { height: number; width: number } {
  const isDesktop = viewportWidth >= mobileShellLayout.desktopBreakpoint;

  const maxWidth = isDesktop
    ? APP_OPEN_POPUP_MAX_WIDTH_DESKTOP
    : APP_OPEN_POPUP_MAX_WIDTH_MOBILE;
  const verticalReserve = isDesktop
    ? mobileShellLayout.desktopHeaderHeight + spacing.lg
    : spacing.xl;

  const slotWidth = Math.max(
    0,
    Math.min(viewportWidth - spacing.lg * 2, maxWidth),
  );
  const slotHeight = Math.max(0, viewportHeight - verticalReserve * 2);

  const ratio = isUsableRatio(imageRatio)
    ? imageRatio
    : isDesktop
      ? FALLBACK_RATIO_DESKTOP
      : FALLBACK_RATIO_MOBILE;

  let width = slotWidth;
  let height = slotWidth / ratio;

  // Taller than the screen: the width gives way so the whole card still fits.
  if (slotHeight > 0 && height > slotHeight) {
    height = slotHeight;
    width = slotHeight * ratio;
  }

  // Wider than the close control is tall: the height gives way instead, and
  // the artwork letterboxes inside the band. Never past the slot itself.
  const minHeight =
    slotHeight > 0
      ? Math.min(closeControlFootprint(viewportWidth), slotHeight)
      : 0;
  if (height < minHeight) {
    height = minHeight;
  }

  return { height: Math.round(height), width: Math.round(width) };
}

/**
 * Should a tap on the artwork be ignored because the card just changed size?
 *
 * The card is centred, so when the artwork's true shape lands the card's top
 * edge moves — and the close control, pinned inside that corner, moves with
 * it. For artwork taller than the shape the popup opened at, the close control
 * moves UP and the artwork takes over where it used to be. A finger already on
 * its way to the close control would then land on the promo link and navigate
 * the member out of the app.
 *
 * One entrance window is long enough to cover a reach that was already in
 * flight and short enough that no deliberate tap is ever swallowed. A card
 * that has never resized (`resizedAtMs` 0) is never guarded, so the very first
 * tap on a settled popup always counts.
 */
export function appOpenPopupTapFollowsResize(
  nowMs: number,
  resizedAtMs: number,
): boolean {
  if (resizedAtMs <= 0) {
    return false;
  }
  return nowMs - resizedAtMs < motion.duration.base;
}
