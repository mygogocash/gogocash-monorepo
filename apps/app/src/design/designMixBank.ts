import { StyleSheet, type TextStyle } from "react-native";

import type { ThemeColors } from "@mobile/theme/colorPalettes";

import { designMixSectionTitle, iosTextWeight } from "./designMixType";

/**
 * Local design mix: the bank-style look the owner picked from the Thai bank
 * apps (night drawing, 2026-10-07). Values are the ones on the approved
 * drawing; light mode keeps the light drawing's white plates.
 */
export type DesignMixBankPlate = {
  readonly background: string;
  readonly border: string;
  readonly icon: string;
  readonly shadow: string;
};

export function designMixBankPlate(colors: ThemeColors, disabled = false): DesignMixBankPlate {
  if (colors.isDark) {
    return disabled
      ? { background: colors.fieldMuted, border: colors.border, icon: colors.textSoft, shadow: "none" }
      : { background: "#232A27", border: colors.borderStrong, icon: colors.primaryDark, shadow: "none" };
  }
  return disabled
    ? { background: colors.background, border: "#E6E9E8", icon: "#9AA3A0", shadow: "none" }
    : { background: colors.card, border: "#E3E8E6", icon: colors.accent, shadow: "0 2px 8px rgba(0, 0, 0, 0.08)" };
}

/** Header buttons on the green band: a solid disc, like the search pill. */
export function designMixBankHeaderButton(colors: ThemeColors): { readonly background: string; readonly icon: string } {
  return { background: colors.card, icon: colors.isDark ? colors.ink : colors.accent };
}

/**
 * Section titles and their "View all" links at the Thai bank apps' sizes, in
 * even numbers (owner, 2026-10-07). Layered over the Home section styles at
 * the call site, so the shared header look stays untouched outside the mix.
 */
export const DESIGN_MIX_BANK_SECTION_TITLE = { fontSize: 16, lineHeight: 22 } as const;
export const DESIGN_MIX_BANK_SECTION_ACTION = { fontSize: 14 } as const;

/** The same, folded into a Home styles object (keeps `styles.sectionTitle` call sites as they are). */
export function withDesignMixBankSectionType<T extends { sectionTitle: TextStyle; sectionAction: TextStyle }>(styles: T): T {
  return {
    ...styles,
    sectionTitle: {
      ...StyleSheet.flatten(styles.sectionTitle),
      ...DESIGN_MIX_BANK_SECTION_TITLE,
      ...iosTextWeight("sectionTitle"),
    },
    sectionAction: { ...StyleSheet.flatten(styles.sectionAction), ...DESIGN_MIX_BANK_SECTION_ACTION },
  };
}

/** Every section title in the app at 16 Bold (owner, 2026-10-07), folded into a Home styles object. */
export function withDesignMixSectionTitles<T extends { sectionTitle: TextStyle; sectionTitleSmall: TextStyle }>(
  styles: T,
): T {
  const sectionTitle = designMixSectionTitle();
  if (!sectionTitle) return styles;
  return {
    ...styles,
    sectionTitle: { ...StyleSheet.flatten(styles.sectionTitle), ...sectionTitle },
    sectionTitleSmall: { ...StyleSheet.flatten(styles.sectionTitleSmall), ...sectionTitle },
  };
}
