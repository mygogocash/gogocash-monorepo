import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";

export function resolveProfileHeroForegroundColors(colors: ThemeColors) {
  return {
    badgeIcon: pickThemed(colors, colors.accent, "#142C28"),
    copyIcon: pickThemed(colors, colors.accent, colors.white),
    rowLabel: pickThemed(colors, colors.accent, "#FAFAFA"),
    rowValue: pickThemed(colors, colors.ink, "#FAFAFA"),
  } as const;
}

export function resolveProfileStatusPillForegroundColors(colors: ThemeColors) {
  return {
    freeMarker: pickThemed(colors, colors.accentSoft, "#18D49A"),
    label: pickThemed(colors, colors.accent, "#FAFAFA"),
    paidMarker: pickThemed(colors, "#7A5C00", "#D4AF37"),
  } as const;
}
