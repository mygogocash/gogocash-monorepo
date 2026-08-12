import { Link } from "expo-router";
import { Landmark as BankIcon, SquarePlus as AddIcon } from "@mobile/theme/icons";
import { StyleSheet, Text, useWindowDimensions, View } from "react-native";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { ProfileSubPageFrame } from "@mobile/components/ProfileSubPageFrame";
import { WithdrawMethodEmptyIllustration } from "@mobile/components/WithdrawMethodEmptyIllustration";
import { haptics } from "@mobile/lib/haptics";
import { useCopy } from "@mobile/i18n/useCopy";
import { mobileShellLayout, webWithdrawMethodPage } from "@mobile/design/webDesignParity";
import { maskAccountNumber, type PayoutMethod } from "@mobile/withdraw/payoutMethodModel";
import { usePayoutMethods } from "@mobile/withdraw/usePayoutMethods";
import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { radii, shadows, spacing, typography } from "@mobile/theme/tokens";

type WithdrawMethodListItem = {
  id: string;
  accountName: string;
  bankName: string;
  maskedAccount: string;
  isDefault: boolean;
};

export function CustomerWithdrawMethodScreen() {
  const styles = useThemedStyles(createWithdrawMethodScreenStyles);
  const tc = useCopy();
  const { methods, status } = usePayoutMethods();

  return (
    <ProfileSubPageFrame contentStyle={styles.content} title={tc(webWithdrawMethodPage.title)}>
      {/* #1427 — Add Methods follows the cards it adds to.
          It used to share a row with the heading, so the primary action for
          this page sat above the list a member came to read, and on narrow
          screens it squeezed the title. Below the grid it reads as "here are
          your methods, add another". */}
      <WithdrawMethodHeader />
      {/* Owner design 2026-08-12: a member with nothing saved gets the wallet
          illustration and two lines of direction instead of a heading over
          empty space. Gated on the hook's own `status` rather than on
          `methods.length` — length is 0 while the request is in flight and
          when it fails, and "add your first method" is wrong in both. */}
      {status === "empty" ? <WithdrawMethodEmptyState /> : <WithdrawMethodGrid methods={methods} />}
      <WithdrawMethodAddAction />
    </ProfileSubPageFrame>
  );
}

function WithdrawMethodEmptyState() {
  const styles = useThemedStyles(createWithdrawMethodScreenStyles);
  const tc = useCopy();
  return (
    <View style={styles.emptyState}>
      <WithdrawMethodEmptyIllustration />
      <View style={styles.emptyCopy}>
        <Text style={styles.emptyLine}>{tc(webWithdrawMethodPage.emptyLine1)}</Text>
        <Text style={styles.emptyLine}>{tc(webWithdrawMethodPage.emptyLine2)}</Text>
      </View>
    </View>
  );
}

function WithdrawMethodHeader() {
  const styles = useThemedStyles(createWithdrawMethodScreenStyles);
  const tc = useCopy();
  return (
    <View style={styles.headerRow}>
      <Text style={styles.heading}>{tc(webWithdrawMethodPage.heading)}</Text>
    </View>
  );
}

function WithdrawMethodAddAction() {
  const styles = useThemedStyles(createWithdrawMethodScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  return (
    <Link asChild href="/method/create">
      <MotionPressable pressScale={0.98} style={styles.addButton}>
        <AddIcon color={colors.onPrimaryDark} size={16} strokeWidth={typography.iconStrokeWidth} />
        <Text style={styles.addButtonText}>{tc(webWithdrawMethodPage.addLabel)}</Text>
      </MotionPressable>
    </Link>
  );
}

function WithdrawMethodGrid({ methods }: { methods: readonly PayoutMethod[] }) {
  const styles = useThemedStyles(createWithdrawMethodScreenStyles);
  const { width } = useWindowDimensions();
  const twoColumn = width >= mobileShellLayout.desktopBreakpoint;

  return (
    <View style={styles.methodGrid}>
      {methods.map((method) => (
        <WithdrawMethodBankCard
          key={method.id}
          method={{
            id: method.id,
            accountName: method.accountName,
            bankName: method.bankName,
            maskedAccount: method.maskedAccount ?? maskAccountNumber(method.accountNo),
            isDefault: method.isDefault,
          }}
          style={twoColumn ? styles.methodCardDesktop : styles.methodCardMobile}
        />
      ))}
    </View>
  );
}

function WithdrawMethodBankCard({
  method,
  style,
}: {
  method: WithdrawMethodListItem;
  style: object;
}) {
  const styles = useThemedStyles(createWithdrawMethodScreenStyles);
  const { colors } = useTheme();
  return (
    <Link asChild href={`/method/create?id=${method.id}` as never}>
      {/* Wave B (B3) — selecting a saved payout method is a meaningful pick, so a
          medium-impact haptic acknowledges the tap before navigating to edit it
          (fire-and-forget; no-op on web). Navigation stays owned by the Link. */}
      <MotionPressable
        onPress={() => {
          void haptics.impact();
        }}
        pressScale={0.99}
        style={StyleSheet.flatten([styles.methodCard, style])}
      >
        {method.isDefault ? <DefaultBadge /> : null}
        <View style={styles.methodCardContent}>
          <BankIcon color={colors.primaryDark} size={32} strokeWidth={1.5} />
          <View style={styles.methodCopy}>
            <Text style={styles.methodAccountName}>{method.accountName}</Text>
            <Text style={styles.methodMeta}>
              {method.bankName}
              {"  ·  "}
              <Text style={styles.methodAccountTail}>{method.maskedAccount}</Text>
            </Text>
          </View>
        </View>
      </MotionPressable>
    </Link>
  );
}

function DefaultBadge() {
  const styles = useThemedStyles(createWithdrawMethodScreenStyles);
  const tc = useCopy();
  return (
    <View style={styles.defaultBadge}>
      <Text style={styles.defaultBadgeText}>{tc(webWithdrawMethodPage.defaultLabel)}</Text>
    </View>
  );
}

function createWithdrawMethodScreenStyles(colors: ThemeColors) {
  return StyleSheet.create({
  surface: {
    backgroundColor: colors.card,
    borderColor: colors.border,
    borderRadius: 24,
    borderWidth: 1,
    boxShadow: shadows.cardCss,
    overflow: "hidden",
    width: "100%",
  },
  withdrawMethodSurfaceSpacing: {
    marginTop: 18,
  },
  topBar: {
    alignItems: "center",
    backgroundColor: colors.card,
    borderBottomColor: colors.border,
    borderBottomWidth: 1,
    flexDirection: "row",
    gap: spacing.sm,
    minHeight: 48,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  topBarTitle: {
    color: colors.accent,
    fontFamily: typography.family,
    fontSize: 18,
    fontWeight: "600",
  },
  content: {
    gap: 40,
    paddingBottom: 22,
    paddingHorizontal: 18,
    paddingTop: 28,
  },
  headerRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: spacing.md,
    justifyContent: "space-between",
    minWidth: 0,
  },
  heading: {
    color: pickThemed(colors, "#102217", colors.accent),
    flex: 1,
    fontFamily: typography.family,
    fontSize: 22,
    fontWeight: "600",
    lineHeight: 31,
    minWidth: 0,
  },
  // Owner design 2026-08-12: illustration centred over two lines of direction,
  // with the Add Methods pill following below (kept there by #1427).
  emptyState: {
    alignItems: "center",
    gap: spacing.lg,
    paddingVertical: spacing.xl,
    width: "100%",
  },
  emptyCopy: {
    alignItems: "center",
    gap: 2,
  },
  emptyLine: {
    color: colors.ink,
    fontFamily: typography.family,
    fontSize: typography.body,
    fontWeight: "400",
    lineHeight: typography.bodyLineHeight,
    textAlign: "center",
  },
  addButton: {
    alignItems: "center",
    backgroundColor: colors.primary,
    borderRadius: radii.chip,
    flexDirection: "row",
    gap: 12,
    height: 44,
    justifyContent: "center",
    minWidth: 166,
    paddingHorizontal: 24,
    // #1427 — below the grid it is its own row, so centre it rather than letting
    // it stretch the full width of the surface.
    alignSelf: "center",
  },
  addButtonText: {
    color: colors.onPrimaryDark,
    fontFamily: typography.family,
    fontSize: 16,
    fontWeight: "500",
  },
  methodGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 24,
    width: "100%",
  },
  methodCard: {
    alignItems: "flex-start",
    backgroundColor: pickThemed(colors, "#F6FDFB", colors.primarySoft),
    borderColor: pickThemed(colors, "#D8EDE4", colors.border),
    borderRadius: radii.md,
    borderWidth: 1,
    boxShadow: shadows.cardCss,
    justifyContent: "space-between",
    minHeight: 183,
    overflow: "visible",
    paddingHorizontal: 24,
    paddingVertical: 16,
    position: "relative",
  },
  methodCardMobile: {
    width: "100%",
  },
  methodCardDesktop: {
    flexGrow: 1,
    flexShrink: 1,
    width: "47%",
  },
  methodCardContent: {
    gap: 16,
  },
  methodCopy: {
    gap: 4,
  },
  methodAccountName: {
    color: pickThemed(colors, "#103522", colors.accent),
    fontFamily: typography.family,
    fontSize: 20,
    fontWeight: "600",
    lineHeight: 28,
  },
  methodMeta: {
    color: pickThemed(colors, "#3D6B5C", colors.muted),
    flexWrap: "wrap",
    fontFamily: typography.family,
    fontSize: 14,
    fontWeight: "400",
    lineHeight: 20,
  },
  methodAccountTail: {
    color: pickThemed(colors, "#2D6A4F", colors.accentSoft),
    fontWeight: "500",
  },
  defaultBadge: {
    alignItems: "center",
    backgroundColor: colors.primary,
    borderBottomLeftRadius: 100,
    borderTopLeftRadius: 100,
    boxShadow: "0 2px 12px rgba(0,204,153,0.35)",
    justifyContent: "center",
    paddingHorizontal: 16,
    paddingVertical: 4,
    position: "absolute",
    right: 0,
    top: 30,
  },
  defaultBadgeText: {
    color: colors.onPrimaryDark,
    fontFamily: typography.family,
    fontSize: 14,
    fontWeight: "500",
    lineHeight: 20,
  },
});
}
