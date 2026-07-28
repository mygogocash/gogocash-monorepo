import { Link } from "expo-router";
import { Pressable, StyleSheet, Text, View } from "react-native";

import {
  isMyCashbackLinkFlowAvailable,
  resolveLinkedMyCashbackAccounts,
} from "@mobile/account/myCashbackSurfaces";
import { useLinkedMyCashbackAccountRows } from "@mobile/account/useLinkedMyCashbackAccountRows";
import { useToast } from "@mobile/hooks/useToast";
import { getMobileEnv } from "@mobile/config/env";
import { useCopy } from "@mobile/i18n/useCopy";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { radii, spacing, typography } from "@mobile/theme/tokens";

// Fixtures keep this demo row; live builds use GET /user/balance/me/mycashback (#957).
// #810: never show this fixture row on a backend build.
const PROFILE_LINKED_MYCASHBACK = [{ id: "mc-5678", masked: "***5678" }] as const;

/**
 * "Have you ever had an account(s) with MyCashBack?" — link/unlink block.
 * Lives on MyCashBack Setup (#1119); linking routes to /link-mycashback when claim
 * is live (#957). Unlink stays a placeholder toast until a real unlink API ships.
 */
export function ProfileMyCashbackLinkSection() {
  const styles = useThemedStyles(createMyCashbackLinkSectionStyles);
  const tc = useCopy();
  const toast = useToast();
  const accountDataSource = getMobileEnv().accountDataSource;
  const linkFlowAvailable = isMyCashbackLinkFlowAvailable(accountDataSource);
  const liveLinkedAccounts = useLinkedMyCashbackAccountRows();
  const linkedAccounts = resolveLinkedMyCashbackAccounts(
    accountDataSource,
    PROFILE_LINKED_MYCASHBACK,
    liveLinkedAccounts,
  );
  const linkCtaLabel = tc("Link your account here !!");
  const unavailableToast = `${tc("This sign-in method is not available yet.")} ${tc("Try another option or check back later.")}`;
  return (
    <View style={styles.linkSectionCard}>
      <View style={styles.myCashbackHeaderRow}>
        <Text style={styles.myCashbackQuestion}>
          {tc("Have you ever had an account(s) with MyCashBack?")}
        </Text>
        {linkFlowAvailable ? (
          <Link asChild href="/link-mycashback">
            <Pressable accessibilityRole="link" style={styles.linkInline}>
              <Text style={styles.myCashbackLinkCta}>{linkCtaLabel}</Text>
            </Pressable>
          </Link>
        ) : (
          <Pressable
            accessibilityRole="button"
            onPress={() => toast.show(unavailableToast)}
            style={styles.linkInline}
          >
            <Text style={styles.myCashbackLinkCta}>{linkCtaLabel}</Text>
          </Pressable>
        )}
      </View>
      <Text style={styles.myCashbackDescription}>
        {tc(
          "For users with multiple MyCashBack accounts, you may link all of them to your GoGoCash profile here to manage your balances and activities from one centralized location.",
        )}
      </Text>
      {linkedAccounts.map((account) => (
        <View key={account.id} style={styles.linkedAccountRow}>
          <View style={styles.linkedAccountInfo}>
            <Text numberOfLines={1} style={styles.linkedAccountName}>
              MyCashBack
            </Text>
            <Text numberOfLines={1} style={styles.linkedAccountMasked}>
              {account.masked}
            </Text>
          </View>
          <View style={styles.linkedAccountActions}>
            <View style={styles.linkedPill}>
              <Text style={styles.linkedPillText}>{tc("Linked")}</Text>
            </View>
            <Pressable
              accessibilityRole="button"
              onPress={() =>
                toast.show(
                  `${tc("This sign-in method is not available yet.")} ${tc("Try another option or check back later.")}`,
                )
              }
              style={styles.linkInline}
            >
              <Text style={styles.unlinkText}>{tc("Unlink")}</Text>
            </Pressable>
          </View>
        </View>
      ))}
    </View>
  );
}

function createMyCashbackLinkSectionStyles(colors: ThemeColors) {
  return StyleSheet.create({
    linkSectionCard: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: 24,
      borderWidth: 1,
      gap: spacing.md,
      padding: spacing.lg,
    },
    myCashbackHeaderRow: {
      alignItems: "center",
      flexDirection: "row",
      flexWrap: "wrap",
      gap: 12,
      justifyContent: "space-between",
    },
    myCashbackQuestion: {
      color: colors.ink,
      flex: 1,
      fontFamily: typography.family,
      fontSize: 16,
      fontWeight: "500",
      minWidth: 220,
    },
    linkInline: {
      outlineColor: "transparent",
      outlineWidth: 0,
    },
    myCashbackLinkCta: {
      color: colors.link,
      fontFamily: typography.family,
      fontSize: 16,
      fontWeight: "500",
      textDecorationLine: "underline",
    },
    myCashbackDescription: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 14,
      lineHeight: 21,
    },
    linkedAccountRow: {
      borderColor: colors.border,
      borderRadius: radii.md,
      borderWidth: 1,
      flexDirection: "column",
      gap: spacing.sm,
      minHeight: 56,
      paddingHorizontal: 16,
      paddingVertical: 12,
    },
    linkedAccountInfo: {
      alignItems: "center",
      flexDirection: "row",
      flexWrap: "wrap",
      gap: 8,
      minWidth: 0,
    },
    linkedAccountName: {
      color: colors.ink,
      flexShrink: 0,
      fontFamily: typography.family,
      fontSize: 16,
      fontWeight: "600",
    },
    linkedAccountMasked: {
      color: colors.muted,
      flexShrink: 1,
      fontFamily: typography.family,
      fontSize: 16,
      fontVariant: ["tabular-nums"],
      fontWeight: "500",
      minWidth: 0,
    },
    linkedAccountActions: {
      alignItems: "center",
      alignSelf: "flex-end",
      flexDirection: "row",
      flexShrink: 0,
      gap: 12,
    },
    linkedPill: {
      backgroundColor: colors.primary,
      borderRadius: radii.chip,
      paddingHorizontal: 14,
      paddingVertical: 6,
    },
    linkedPillText: {
      color: colors.white,
      fontFamily: typography.family,
      fontSize: 13,
      fontWeight: "600",
    },
    unlinkText: {
      color: colors.link,
      fontFamily: typography.family,
      fontSize: 12,
      fontWeight: "500",
      textDecorationLine: "underline",
    },
  });
}
