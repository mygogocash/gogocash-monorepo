import { darkColors, lightColors } from "@mobile/theme/colorPalettes";

import type {
  WalletWidgetPalette,
  WidgetStyle,
} from "./walletWidgetTypes";

/**
 * Widget colours for the approved styles (design board "3 · Styles and
 * privacy", owner approval 2026-10-22).
 *
 * Values come from `colorPalettes.ts` wherever the design uses an existing
 * token, so a palette retune moves the widget too. The few design-only shades
 * (the green card's divider and strip, the light card's secondary text and
 * brand label) have no token and are written out with the design reference.
 *
 * Measured contrast (WCAG 2.x) on each ground; every text pair clears AA:
 *   green  ink #FFFFFF 7.91:1 · soft #D8F8EF 7.01:1 (5.51:1 on the strip)
 *   light  ink #3B3B3B 11.20:1 · soft #5F5F5F 6.39:1 (5.65:1 on the strip)
 *          · brand #00775A 5.55:1
 *   dark   ink #E8ECEA 14.01:1 · soft #9AA3A0 6.46:1 (5.20:1 on the strip)
 *          · brand #33D9AD 9.28:1
 * The "G" mark is white on brand green (2.08:1), the owner's recorded decision
 * for text on #00CC99 (see `onPrimary` in colorPalettes.ts). It is a logo
 * glyph beside the written brand name, not the only carrier of meaning.
 */

/** S1 · Green, the default. */
export const WALLET_WIDGET_GREEN: WalletWidgetPalette = {
  background: lightColors.accent,
  ink: lightColors.white,
  soft: lightColors.primarySoft,
  brandLabel: lightColors.primarySoft,
  mark: lightColors.primary,
  markInk: lightColors.onPrimary,
  // Design A2: the hairline between the two amounts.
  divider: "#2E7F69",
  // Design A2: the "Latest" strip.
  strip: "#0B6E54",
};

/** S2 · Light. */
export const WALLET_WIDGET_LIGHT: WalletWidgetPalette = {
  background: lightColors.card,
  ink: lightColors.ink,
  // Design S2 secondary text; `muted` (#7F7F7F) is lighter than the design.
  soft: "#5F5F5F",
  // Design S2 brand label.
  brandLabel: "#00775A",
  mark: lightColors.primary,
  markInk: lightColors.onPrimary,
  divider: lightColors.border,
  strip: lightColors.background,
};

/** S3 · Dark. */
export const WALLET_WIDGET_DARK: WalletWidgetPalette = {
  background: darkColors.card,
  ink: darkColors.ink,
  soft: darkColors.muted,
  brandLabel: darkColors.primaryDark,
  mark: darkColors.primary,
  markInk: darkColors.onPrimary,
  divider: darkColors.border,
  strip: darkColors.border,
};

/**
 * Colours for a style. `auto` returns both halves and the widget picks one
 * from `environment.colorScheme`, so the card follows the phone even while
 * the app is closed.
 */
export function resolveWalletWidgetPalettes(style: WidgetStyle): {
  colors: WalletWidgetPalette;
  colorsDark: WalletWidgetPalette | null;
} {
  switch (style) {
    case "light":
      return { colors: WALLET_WIDGET_LIGHT, colorsDark: null };
    case "dark":
      return { colors: WALLET_WIDGET_DARK, colorsDark: null };
    case "auto":
      return { colors: WALLET_WIDGET_LIGHT, colorsDark: WALLET_WIDGET_DARK };
    case "green":
    default:
      return { colors: WALLET_WIDGET_GREEN, colorsDark: null };
  }
}
