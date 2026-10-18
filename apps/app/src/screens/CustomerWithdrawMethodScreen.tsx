import { Link, useRouter } from "expo-router";
import { SquarePlus as AddIcon } from "@mobile/theme/icons";
import { Text } from "@mobile/theme/AppText";
import { StyleSheet, useWindowDimensions, View } from "react-native";

import { CustomerRouteState } from "@mobile/components/CustomerRouteState";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { ProfileSubPageFrame } from "@mobile/components/ProfileSubPageFrame";
import { WithdrawMethodEmptyIllustration } from "@mobile/components/WithdrawMethodEmptyIllustration";
import { PayoutMethodCard } from "@mobile/components/PayoutMethodCard";
import { usePullToRefresh } from "@mobile/hooks/usePullToRefresh";
import { haptics } from "@mobile/lib/haptics";
import { useCopy } from "@mobile/i18n/useCopy";
import { isDesignMixOn } from "@mobile/design/designMix";
import { mobileShellLayout, webWithdrawMethodPage } from "@mobile/design/webDesignParity";
import { useSuppressHostedBottomNav } from "@mobile/navigation/bottomNavHost";
import { useScreenFocused } from "@mobile/navigation/useScreenFocused";
import { MethodListGuide } from "@mobile/screens/guide/method/MethodListGuide";
import { maskAccountNumber, type PayoutMethod } from "@mobile/withdraw/payoutMethodModel";
import { usePayoutMethods } from "@mobile/withdraw/usePayoutMethods";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { radii, shadows, spacing, typography } from "@mobile/theme/tokens";
import { sectionHeaderStyle } from "@mobile/theme/sectionHeader";
import { goBackOr } from "@mobile/navigation/goBackOr";

type WithdrawMethodListItem = {
  id: string;
  accountName: string;
  bankName: string;
  maskedAccount: string;
  isDefault: boolean;
};

export function CustomerWithdrawMethodScreen() {
  const tc = useCopy();
  const { methods, refetch, status } = usePayoutMethods();
  const { width } = useWindowDimensions();

  // Local design mix: Payout methods design C on a phone (owner picked
  // 2026-10-14). A saved crypto wallet is not drawn, so it keeps today's page.
  if (
    width < mobileShellLayout.desktopBreakpoint &&
    isDesignMixOn("guideMethodList") &&
    !methods.some((method) => method.type === "crypto")
  ) {
    return <MethodListGuideScreen methods={methods} refetch={refetch} status={status} />;
  }

  return (
    <ProfileSubPageFrame onRefresh={refetch} title={tc(webWithdrawMethodPage.title)}>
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

function MethodListGuideScreen({ methods, refetch, status }: Pick<ReturnType<typeof usePayoutMethods>, "methods" | "refetch" | "status">) {
  const router = useRouter();
  // Opened with a back arrow, so the hosted bottom bar stands down while it is in front.
  useSuppressHostedBottomNav(useScreenFocused());
  const pull = usePullToRefresh(refetch);
  return (
    <MethodListGuide
      methods={methods}
      onRefresh={pull.onRefresh}
      refreshing={pull.refreshing}
      onAdd={() => router.push("/method/create")}
      onBack={() => goBackOr(router, "/profile")}
      onOpen={(methodId) => {
        void haptics.impact();
        router.push(`/method/create?id=${methodId}` as never);
      }}
      status={status}
    />
  );
}

function WithdrawMethodEmptyState() {
  const tc = useCopy();
  // #1864 — the shared route state carries the copy; the founder-approved wallet
  // illustration (owner design 2026-08-12) rides the `icon` prop rather than
  // being redrawn or cropped into the variant's default icon chip.
  return (
    <CustomerRouteState
      body={tc(webWithdrawMethodPage.emptyLine2)}
      embedded
      icon={<WithdrawMethodEmptyIllustration />}
      reason="zero"
      testID="withdraw-method-empty-state"
      title={tc(webWithdrawMethodPage.emptyLine1)}
      variant="empty"
    />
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
        <AddIcon color={colors.onPrimary} size={16} strokeWidth={typography.iconStrokeWidth} />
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
        style={StyleSheet.flatten([style])}
      >
        {/* The card owns its own surface — ground, radius, padding and lift — so this stays
            a bare pressable wrapper and the list only decides the WIDTH. */}
        <PayoutMethodCard
          accountName={method.accountName}
          bankName={method.bankName}
          isDefault={method.isDefault}
          maskedAccount={method.maskedAccount}
        />
      </MotionPressable>
    </Link>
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
    fontSize: 20,
    fontWeight: "600",
  },
  headerRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: spacing.md,
    justifyContent: "space-between",
    minWidth: 0,
  },
  heading: sectionHeaderStyle(colors, {
    flex: 1,
    minWidth: 0,
  }),
  // #1864 — the empty-state layout/typography moved to the shared CustomerRouteState
  // (illustration centred over the two lines of direction, Add Methods still below —
  // kept there by #1427).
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
    color: colors.onPrimary,
    fontFamily: typography.family,
    fontSize: 17,
    fontWeight: "500",
  },
  methodGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 24,
    width: "100%",
  },
  methodCardMobile: {
    width: "100%",
  },
  methodCardDesktop: {
    flexGrow: 1,
    flexShrink: 1,
    width: "47%",
  },
});
}
