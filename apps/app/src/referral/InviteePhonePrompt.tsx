import { useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";

import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";
import { isProfilePhoneLinkSupported } from "@mobile/auth/phoneLink";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { useCatalogCountry } from "@mobile/i18n/useCatalogCountry";
import { useCopy } from "@mobile/i18n/useCopy";
import { findRouteById } from "@mobile/navigation/routes";
import { useQuestTaskRows } from "@mobile/quest/questTaskResource";
import { Text } from "@mobile/theme/AppText";
import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import { radii, spacing, typography } from "@mobile/theme/tokens";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

import {
  inviteePhonePromptVisible,
  readInviteeMember,
  type InviteeMember,
} from "./inviteePhonePromptRules";
import {
  readInviteePhonePromptSnooze,
  readInviteePhonePromptSnoozeSync,
  snoozeInviteePhonePrompt,
} from "./inviteePhonePromptMemory";

/**
 * The words. The two buttons reuse translated entries: "Verify phone" (Daily
 * Rewards) and "Not now" (the legal prompt).
 */
const COPY = {
  title: "Help your friend earn their reward",
  body: "The friend who invited you can earn quest points when you verify your phone number.",
  verify: "Verify phone",
  notNow: "Not now",
} as const;

/**
 * #2586 decision D18: on Home, an invited friend with no verified phone is
 * asked to verify it while the approved referral rules run, because their
 * inviter's join points wait for it (the rules: inviteePhonePromptRules.ts).
 *
 * "Verify phone" opens the existing add-phone flow (/profile/verify-phone,
 * with its "Confirm it's you" step when the server asks for one). That flow
 * takes Thai numbers only and runs on web, iOS and Android, so the card shows
 * only there. Either button hides the card for 7 days
 * (inviteePhonePromptMemory.ts); "Verify phone" too, because the profile
 * read stays cached for 5 minutes after the phone is added.
 *
 * The quest rows are read only for an invited member with no verified phone.
 */
export function InviteePhonePrompt() {
  const market = useCatalogCountry();
  // The profile is read only where the card can apply (the same gates here).
  const applies = market === "TH" && isProfilePhoneLinkSupported(Platform.OS);
  const profile = useCustomerAccountResource({
    enabled: applies,
    fixtureData: null,
    resourceId: "profile",
  });
  const member =
    applies && profile.status === "ready"
      ? readInviteeMember(profile.data)
      : null;
  if (!member) return null;
  return <InviteePhonePromptCard key={member.accountId} member={member} />;
}

function InviteePhonePromptCard({ member }: { member: InviteeMember }) {
  const styles = useThemedStyles(createInviteePhonePromptStyles);
  const tc = useCopy();
  const router = useRouter();
  const { rows } = useQuestTaskRows();
  // Read at once where the store is synchronous (web); undefined until then.
  const [snoozedUntilMs, setSnoozedUntilMs] = useState<
    number | null | undefined
  >(() => readInviteePhonePromptSnoozeSync(member.accountId));

  useEffect(() => {
    let active = true;
    void readInviteePhonePromptSnooze(member.accountId).then((until) => {
      if (active) setSnoozedUntilMs(until);
    });
    return () => {
      active = false;
    };
  }, [member.accountId]);

  if (
    !inviteePhonePromptVisible({
      member,
      rows,
      snoozedUntilMs,
      nowMs: Date.now(),
    })
  ) {
    return null;
  }

  const hide = () =>
    setSnoozedUntilMs(snoozeInviteePhonePrompt(member.accountId));

  return (
    <View style={styles.card} testID="invitee-phone-prompt">
      <Text accessibilityRole="header" style={styles.title}>
        {tc(COPY.title)}
      </Text>
      <Text style={styles.body}>{tc(COPY.body)}</Text>
      <View style={styles.actions}>
        <MotionPressable
          accessibilityRole="button"
          hoverLift={false}
          onPress={() => {
            hide();
            router.push(
              findRouteById("profileVerifyPhone").nativePath as never,
            );
          }}
          style={styles.action}
          testID="invitee-phone-prompt-verify"
        >
          <Text style={styles.actionText}>{tc(COPY.verify)}</Text>
        </MotionPressable>
        <MotionPressable
          accessibilityRole="button"
          hoverLift={false}
          onPress={hide}
          style={styles.secondaryAction}
          testID="invitee-phone-prompt-not-now"
        >
          <Text style={styles.secondaryActionText}>{tc(COPY.notNow)}</Text>
        </MotionPressable>
      </View>
    </View>
  );
}

function createInviteePhonePromptStyles(colors: ThemeColors) {
  return StyleSheet.create({
    card: {
      backgroundColor: colors.warningSoft,
      borderColor: pickThemed(colors, "#F0D9A8", "#6B5A2E"),
      borderRadius: radii.md,
      borderWidth: 1,
      gap: spacing.sm,
      padding: spacing.md,
      width: "100%",
    },
    title: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 17,
      fontWeight: "700",
      lineHeight: 22,
    },
    body: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "500",
      lineHeight: 20,
    },
    actions: {
      alignItems: "center",
      flexDirection: "row",
      flexWrap: "wrap",
      gap: spacing.sm,
    },
    action: {
      alignItems: "center",
      backgroundColor: colors.primary,
      borderRadius: radii.chip,
      justifyContent: "center",
      minHeight: 44,
      paddingHorizontal: 18,
    },
    actionText: {
      color: colors.onPrimary,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "600",
    },
    secondaryAction: {
      alignItems: "center",
      justifyContent: "center",
      minHeight: 44,
      paddingHorizontal: 12,
    },
    secondaryActionText: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "600",
    },
  });
}
