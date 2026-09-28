import { Pressable, StyleSheet, View } from "react-native";

import { SurfaceCard } from "@mobile/components/v2/SurfaceCard";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { v2Shape, v2Space, v2Surfaces, v2Type } from "@mobile/theme/v2Tokens";

import type {
  MembershipErrorNotice,
  MembershipNoticeTone,
  MembershipStateCopy,
} from "./membershipPaywallModel";

/*
 * Every closed paywall state (not in region, terms, sales paused, store down,
 * LINE, ...) is one calm card: the reason in plain words and, when there is
 * one, the single remedy. No upsell, no countdown, no second ask.
 */

export function MembershipSecondaryButton({
  busy = false,
  label,
  onPress,
  role = "button",
  testID,
}: {
  readonly busy?: boolean;
  readonly label: string;
  readonly onPress: () => void;
  readonly role?: "button" | "link";
  readonly testID?: string;
}) {
  const styles = useThemedStyles(createMembershipStateCardStyles);
  return (
    <Pressable
      accessibilityLabel={label}
      accessibilityRole={role}
      accessibilityState={{ busy, disabled: busy }}
      disabled={busy}
      onPress={onPress}
      style={[styles.secondaryButton, busy ? styles.secondaryButtonBusy : null]}
      testID={testID}
    >
      <Text style={styles.secondaryButtonText}>{label}</Text>
    </Pressable>
  );
}

function toneColor(colors: ThemeColors, tone: MembershipNoticeTone): string {
  if (tone === "danger") return colors.danger;
  // Light `warning` text measures 4.24:1 on the card and page, under AA for
  // these caption-size money notices ("Payment pending…"). Dark clears it.
  if (tone === "warning") {
    return pickThemed(colors, v2Surfaces(colors).inkStrong, colors.warning);
  }
  return colors.muted;
}

/** An error or outcome line under the CTA or a card; never a blocking wall. */
export function MembershipInlineNotice({
  notice,
  onCheckStatus,
}: {
  readonly notice: MembershipErrorNotice;
  readonly onCheckStatus: () => void;
}) {
  const tc = useCopy();
  const styles = useThemedStyles(createMembershipStateCardStyles);
  const { colors } = useTheme();
  return (
    <View
      accessibilityLiveRegion="polite"
      style={styles.inline}
      testID="membership-v2-notice"
    >
      <Text style={[styles.inlineText, { color: toneColor(colors, notice.tone) }]}>{notice.message}</Text>
      {notice.code ? (
        <Text style={styles.code}>{tc("Error code: {code}", { code: notice.code })}</Text>
      ) : null}
      {notice.offerStatusCheck ? (
        <MembershipSecondaryButton
          label={tc("Check membership status")}
          onPress={onCheckStatus}
          testID="membership-v2-check-status"
        />
      ) : null}
    </View>
  );
}

export function MembershipStateCard({
  actionBusy,
  actionLabel,
  copy,
  onAction,
  testID = "membership-v2-state",
}: {
  readonly actionBusy?: boolean;
  readonly actionLabel: string | null;
  readonly copy: MembershipStateCopy;
  readonly onAction: (() => void) | null;
  readonly testID?: string;
}) {
  const styles = useThemedStyles(createMembershipStateCardStyles);
  return (
    <SurfaceCard style={styles.card} testID={testID}>
      <Text accessibilityLiveRegion="polite" style={styles.message}>
        {copy.message}
      </Text>
      {actionLabel && onAction ? (
        <MembershipSecondaryButton
          busy={actionBusy}
          label={actionLabel}
          onPress={onAction}
          testID={`${testID}-action`}
        />
      ) : null}
    </SurfaceCard>
  );
}

function createMembershipStateCardStyles(colors: ThemeColors) {
  const surfaces = v2Surfaces(colors);
  return StyleSheet.create({
    card: {
      gap: v2Space.sm,
      padding: v2Space.md,
    },
    message: {
      ...v2Type.body,
      color: surfaces.inkStrong,
    },
    inline: {
      gap: v2Space.xs,
    },
    inlineText: {
      ...v2Type.caption,
    },
    code: {
      ...v2Type.caption,
      color: colors.muted,
    },
    secondaryButton: {
      alignItems: "center",
      alignSelf: "stretch",
      borderColor: colors.primary,
      borderRadius: v2Shape.pill,
      borderWidth: 1,
      justifyContent: "center",
      minHeight: 44,
      paddingHorizontal: v2Space.md,
      paddingVertical: v2Space.xs,
    },
    secondaryButtonBusy: {
      opacity: 0.6,
    },
    secondaryButtonText: {
      ...v2Type.label,
      color: colors.accentSoft,
      textAlign: "center",
    },
  });
}
