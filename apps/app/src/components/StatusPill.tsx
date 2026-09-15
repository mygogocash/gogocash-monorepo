import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import { Text } from "@mobile/theme/AppText";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { typography } from "@mobile/theme/tokens";

/**
 * The status tag on a data row — wallet transactions and missing-order claims.
 *
 * It began as inline styles plus two tone helpers inside CustomerWalletScreen, so the
 * claim rows could only copy it, and copied it badly: every claim status rendered the same
 * green, which left an Approved claim and a Rejected one indistinguishable at a glance.
 * Extracted on the founder's call (2026-08-14) so both surfaces render the same control —
 * the same move ContactSupportSection and CustomerSectionTabs already went through.
 *
 * Tones are the MEANING of the row's state, not its literal status: a screen maps its own
 * statuses onto them, so a surface with four states and a surface with three can share one
 * tag without either inheriting the other's vocabulary.
 *
 * `info` is blue and was added for "under review" (founder call 2026-08-14): a claim that
 * is WITH the team is a different state from one waiting to be picked up, and amber for
 * both said they were the same.
 *
 * Colours are per-theme. One green cannot serve both a near-white row and a dark one — the
 * light fills are the wallet's original values, and dark reaches for the palette's own soft
 * tones so the tag stays legible on the dark card.
 */
/*
 * `outline` is the quiet one, added for the referral invitation row (owner call
 * 2026-09-10). A friend who joined and has not shopped yet is NOT a failure —
 * they did exactly what was asked — so an alarm colour would be a lie, and a
 * filled tag would compete with the green beside it. No fill, just the palette's
 * own line grey.
 */
export type StatusPillTone =
  | "success"
  | "pending"
  | "failed"
  | "info"
  | "outline";

export function StatusPill({
  icon,
  label,
  tone,
}: {
  /**
   * Optional glyph before the label. The referral row marks a STAGE rather than
   * a status — a shopping bag for "has this friend bought anything" — and a word
   * alone reads as a state the member is in rather than one their friend is.
   */
  icon?: ReactNode;
  /** Already-translated status text. */
  label: string;
  tone: StatusPillTone;
}) {
  const styles = useThemedStyles(createStatusPillStyles);

  return (
    <View style={[styles.pill, styles[`${tone}Pill`], icon ? styles.withIcon : null]}>
      {icon}
      <Text style={[styles.text, styles[`${tone}Text`]]}>{label}</Text>
    </View>
  );
}

function createStatusPillStyles(colors: ThemeColors) {
  return StyleSheet.create({
    pill: {
      borderRadius: 999,
      paddingHorizontal: 10,
      paddingVertical: 3,
    },
    withIcon: {
      alignItems: "center",
      flexDirection: "row",
      gap: 5,
    },
    text: {
      fontFamily: typography.family,
      fontSize: 13,
      fontWeight: "400",
    },
    successPill: {
      backgroundColor: pickThemed(colors, "#E6F7ED", colors.primarySoft),
    },
    successText: { color: "#00B14F" },
    pendingPill: {
      backgroundColor: pickThemed(colors, "#FFF4E5", colors.warningSoft),
    },
    pendingText: { color: pickThemed(colors, "#B26A00", "#E8B057") },
    failedPill: {
      backgroundColor: pickThemed(
        colors,
        "#FDECEC",
        "rgba(248, 113, 113, 0.16)",
      ),
    },
    failedText: { color: pickThemed(colors, "#C0392B", colors.danger) },
    infoPill: {
      backgroundColor: pickThemed(colors, "#E8F1FE", "rgba(91, 155, 255, 0.16)"),
    },
    infoText: { color: colors.link },
    // Border instead of fill: it has to read as incomplete without reading as wrong.
    outlinePill: {
      backgroundColor: "transparent",
      borderColor: colors.panelLine,
      borderWidth: 1,
    },
    outlineText: { color: colors.muted },
  });
}
