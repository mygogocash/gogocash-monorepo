import { useRouter } from "expo-router";
import { StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";
import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
import { buildProtectedLoginRedirect } from "@mobile/auth/routeGuard";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";
import { resolveWalletBaseCurrency } from "@mobile/account/walletCurrencyConvertNotice";
import { isWalletSummaryShellBlocking } from "@mobile/account/walletSummaryGate";
import { isCheckWithdrawResponse } from "@mobile/api/walletTypes";
import { resolveBackendListCheck } from "@mobile/screens/v2/activity/activityModel";
import {
  GuestNewHereCard,
  useGuestNewHereCard,
} from "@mobile/screens/v2/home/GuestWelcomeCards";
import {
  mapCheckWithdrawToWalletMetrics,
  resolveWalletListCheckMetricExtras,
} from "@mobile/api/walletMapper";
import { webWalletCashbackSummary } from "@mobile/design/webDesignParity";
import { SpringPressable } from "@mobile/components/SpringPressable";
import { ShimmerBlock } from "@mobile/components/v2/ShimmerBlock";
import { SurfaceCard } from "@mobile/components/v2/SurfaceCard";
import { useSessionEntrance } from "@mobile/components/v2/useSessionEntrance";
import { useCopy } from "@mobile/i18n/useCopy";
import type { CustomerServiceEntry } from "@mobile/navigation/customerServiceRegistry";
import { Text } from "@mobile/theme/AppText";
import { useTheme } from "@mobile/theme/ThemeProvider";
import {
  AlertCircle,
  Banknote,
  ChevronRight,
  ReceiptText,
  UserPlus,
  Wallet,
  type IconComponent,
} from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { v2Shape, v2Space, v2Surfaces } from "@mobile/theme/v2Tokens";

/** Session-entrance key: the card rises once, the first time money is ready. */
const ENTRANCE_KEY = "home-v2:cashback";

type QuickActionSpec = {
  readonly key: string;
  readonly label: string;
  readonly href: string;
  readonly Icon: IconComponent;
};

/*
 * v2 Home cashback card (Gojek's GoPay card). Money only ever comes from the
 * backend wallet responses: guests get a sign-in prompt, loading gets a
 * shape-matched skeleton, a partial failure gets a retry — never a 0.00
 * stand-in. Quick actions are real, policy-allowed routes only; the order-ID
 * claim is never one of them.
 */
export function HomeCashbackSummary({
  referral,
}: {
  /** The registry's Invite Friends entry, present only when referral is live. */
  referral?: CustomerServiceEntry;
}) {
  const { isAuthed, ready } = useAuthGuardSession();
  if (ready && !isAuthed) return <GuestCashbackSlot />;
  if (!ready) return <CashbackLoading />;
  return <MemberCashback referral={referral} />;
}

/**
 * Welcome 2.0 (§4.2): for a guest who has never signed in on this device,
 * "New here?" takes the sign-in strip's place. Nothing while the device memory
 * is read, so neither card flashes first. Welcome 2.0 off: today's strip.
 */
function GuestCashbackSlot() {
  const newHere = useGuestNewHereCard();
  if (newHere === null) return null;
  return newHere ? <GuestNewHereCard /> : <GuestCashbackCard />;
}

function WalletPlate() {
  const { colors } = useTheme();
  return (
    <View style={[styles.plate, { backgroundColor: colors.primarySoft }]}>
      <Wallet color={colors.accentSoft} size={22} weight="duotone" />
    </View>
  );
}

/**
 * Signed-out cashback strip (owner 2026-09-27: same size as the "Explore
 * GoGoPass" strip below the grid). One slim deep-green band: a white wallet
 * badge, the promise, and a white "Sign in" pill. White on accentSoft passes
 * AA (5.1:1) and the pill label is accentSoft on white — never dark ink on
 * mint. The whole strip stays one button, so the name screen readers hear
 * ("Sign in to see your cashback") is unchanged; no amount is shown.
 */
function GuestCashbackCard() {
  const { colors } = useTheme();
  const tc = useCopy();
  const router = useRouter();
  const { style: entrance } = useSessionEntrance(ENTRANCE_KEY, 0, "rise");
  const plate = colors.isDark ? colors.primarySoft : colors.accentSoft;
  const label = colors.isDark ? colors.ink : colors.white;
  return (
    <Animated.View style={entrance}>
      <SpringPressable
        accessibilityRole="button"
        accessibilityLabel={tc("Sign in to see your cashback")}
        onPress={() =>
          router.push(buildProtectedLoginRedirect("/wallet") as never)
        }
        pressScale={motion.scale.subtlePress}
        testID="home-cashback-summary"
        contentStyle={[styles.guestStrip, { backgroundColor: plate, borderColor: plate }]}
      >
        <View style={[styles.guestBadge, { backgroundColor: label }]}>
          <Wallet color={plate} size={16} weight="fill" />
        </View>
        <Text numberOfLines={1} style={[styles.guestStripLabel, { color: label }]}>
          {tc("Sign in to see your cashback")}
        </Text>
        <View style={[styles.guestStripPill, { backgroundColor: label }]}>
          <Text numberOfLines={1} style={[styles.guestStripPillText, { color: plate }]}>
            {tc("Sign in")}
          </Text>
        </View>
      </SpringPressable>
    </Animated.View>
  );
}

function MemberCashback({ referral }: { referral?: CustomerServiceEntry }) {
  // No demo money, even in fixtures/disabled mode. The shared resources scope
  // cache and in-flight results to the current account and validate its JWT.
  const wallet = useCustomerAccountResource<null, unknown>({
    fixtureData: null,
    resourceId: "wallet",
  });
  const transactions = useCustomerAccountResource<null, unknown>({
    fixtureData: null,
    resourceId: "walletTransactions",
  });
  const session = useMobileSessionSnapshot();
  const blocking = isWalletSummaryShellBlocking({
    accountDataSource: wallet.source,
    walletStatus: wallet.status,
    txStatus: transactions.status,
  });
  // A new member's empty list-check is a real zero history (see the helper).
  const listCheck = resolveBackendListCheck(transactions);
  const valid =
    !blocking &&
    wallet.source === "backend" &&
    isCheckWithdrawResponse(wallet.data) &&
    listCheck !== null;
  if (!valid || !isCheckWithdrawResponse(wallet.data) || listCheck === null) {
    const loading =
      wallet.status === "loading" || transactions.status === "loading";
    if (loading) return <CashbackLoading />;
    return (
      <CashbackUnavailable
        onRetry={() => {
          void Promise.all([wallet.retry(), transactions.retry()]);
        }}
      />
    );
  }
  const metrics = mapCheckWithdrawToWalletMetrics(
    wallet.data,
    webWalletCashbackSummary.metrics,
    resolveWalletListCheckMetricExtras(listCheck),
  );
  const available = metrics.find(
    (metric) => metric.metricId === "gogocashWithdrawable",
  );
  const pending = metrics.find((metric) => metric.metricId === "pending");
  // The metric names its own currency (the same one Activity's hero shows);
  // the member's region base is the fallback. Never a hard-coded code.
  const fallbackCurrency = resolveWalletBaseCurrency(session?.region);
  const money = (metric: typeof available) =>
    metric ? `${metric.amount} ${metric.currency || fallbackCurrency}` : null;
  return (
    <CashbackReady
      available={money(available)}
      canWithdraw={(available?.amountTHB ?? 0) > 0}
      pending={money(pending)}
      referral={referral}
    />
  );
}

function CashbackReady({
  available,
  canWithdraw,
  pending,
  referral,
}: {
  available: string | null;
  canWithdraw: boolean;
  pending: string | null;
  referral?: CustomerServiceEntry;
}) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const tc = useCopy();
  const router = useRouter();
  const { style: entrance } = useSessionEntrance(ENTRANCE_KEY, 0, "rise");
  const actions: QuickActionSpec[] = [];
  // Same rule as Activity's Withdraw CTA: a zero balance gets no dead-end tap.
  // The minimum-withdraw threshold stays with /withdraw and its server data.
  if (canWithdraw)
    actions.push({ key: "withdraw", label: tc("Withdraw"), href: "/withdraw", Icon: Banknote });
  actions.push({ key: "history", label: tc("History"), href: "/wallet", Icon: ReceiptText });
  if (referral?.state === "available")
    actions.push({ key: "invite", label: tc("Invite"), href: referral.href, Icon: UserPlus });
  // The card is one button, so its name carries the figures it shows (as the
  // Me strip does); the action alone would hide the money from screen readers.
  const summaryLabel = [
    tc("Available cashback"),
    available,
    pending ? tc("Pending {amount}", { amount: pending }) : null,
    tc("View cashback activity"),
  ]
    .filter(Boolean)
    .join(", ");
  return (
    <Animated.View style={entrance}>
      <SurfaceCard testID="home-cashback-summary">
        <SpringPressable
          accessibilityRole="button"
          accessibilityLabel={summaryLabel}
          onPress={() => router.push("/wallet")}
          pressScale={motion.scale.subtlePress}
          contentStyle={styles.summary}
        >
          <WalletPlate />
          <View style={styles.figures}>
            <Text style={[styles.caption, { color: colors.muted }]}>
              {tc("Available cashback")}
            </Text>
            <Text
              numberOfLines={1}
              style={[styles.amount, { color: surfaces.inkStrong }]}
            >
              {available}
            </Text>
            {pending ? (
              <Text numberOfLines={1} style={[styles.caption, { color: colors.muted }]}>
                {`${tc("Pending")} `}
                <Text style={[styles.pendingAmount, { color: colors.ink }]}>
                  {pending}
                </Text>
              </Text>
            ) : null}
          </View>
          <ChevronRight color={colors.muted} size={18} weight="bold" />
        </SpringPressable>
        <View style={[styles.divider, { backgroundColor: surfaces.borderSubtle }]} />
        <View style={styles.actions}>
          {actions.map((action) => (
            <SpringPressable
              key={action.key}
              accessibilityRole="button"
              accessibilityLabel={action.label}
              onPress={() => router.push(action.href as never)}
              pressScale={motion.scale.tilePress}
              style={styles.action}
              contentStyle={styles.actionContent}
              testID={`home-cashback-action-${action.key}`}
            >
              <View style={[styles.actionIcon, { backgroundColor: colors.primary }]}>
                {/* Dark glyph on the brand fill: ~9:1, where white is 2.08:1. */}
                <action.Icon color={colors.onPrimaryDark} size={18} weight="bold" />
              </View>
              <Text numberOfLines={1} style={[styles.actionLabel, { color: colors.ink }]}>
                {action.label}
              </Text>
            </SpringPressable>
          ))}
        </View>
      </SurfaceCard>
    </Animated.View>
  );
}

function CashbackUnavailable({ onRetry }: { onRetry: () => void }) {
  const { colors } = useTheme();
  const tc = useCopy();
  return (
    <SurfaceCard style={styles.unavailable} testID="home-cashback-summary">
      <View style={styles.unavailableRow}>
        <AlertCircle color={colors.muted} size={20} weight="duotone" />
        <Text style={[styles.unavailableText, { color: colors.ink }]}>
          {tc("Cashback summary is unavailable. You can still explore shops.")}
        </Text>
      </View>
      <SpringPressable
        accessibilityRole="button"
        accessibilityLabel={tc("Retry cashback summary")}
        onPress={onRetry}
        pressScale={motion.scale.subtlePress}
        style={styles.retryBox}
        contentStyle={[styles.retry, { backgroundColor: colors.primarySoft }]}
      >
        <Text style={[styles.retryText, { color: colors.accentSoft }]}>
          {tc("Retry cashback summary")}
        </Text>
      </SpringPressable>
    </SurfaceCard>
  );
}

/** Shape-matched to CashbackReady so the reveal causes no layout shift. */
function CashbackLoading() {
  const tc = useCopy();
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  return (
    <SurfaceCard testID="home-cashback-summary">
      <View
        accessibilityRole="progressbar"
        accessibilityLabel={tc("Loading cashback…")}
        testID="home-cashback-skeleton"
      >
        <View style={styles.summary}>
          <ShimmerBlock height={40} radius={v2Shape.pill} width={40} />
          <View style={styles.figures}>
            <ShimmerBlock height={12} width={96} />
            <ShimmerBlock height={22} width={136} />
            <ShimmerBlock height={12} width={112} />
          </View>
        </View>
        <View style={[styles.divider, { backgroundColor: surfaces.borderSubtle }]} />
        <View style={styles.actions}>
          {[0, 1, 2].map((slot) => (
            <View key={slot} style={[styles.action, styles.actionContent]}>
              <ShimmerBlock height={36} radius={10} width={36} />
              <ShimmerBlock height={10} width={44} />
            </View>
          ))}
        </View>
      </View>
    </SurfaceCard>
  );
}

const styles = StyleSheet.create({
  plate: {
    width: 40,
    height: 40,
    borderRadius: v2Shape.pill,
    alignItems: "center",
    justifyContent: "center",
  },
  guestStrip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 44,
    paddingLeft: 8,
    paddingRight: 8,
    borderRadius: v2Shape.strip,
    borderWidth: 1,
  },
  guestBadge: {
    width: 28,
    height: 28,
    borderRadius: v2Shape.pill,
    alignItems: "center",
    justifyContent: "center",
  },
  guestStripLabel: {
    flex: 1,
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "600",
  },
  guestStripPill: {
    minHeight: 28,
    paddingHorizontal: 12,
    borderRadius: v2Shape.pill,
    justifyContent: "center",
  },
  guestStripPillText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "800",
  },
  guest: {
    flexDirection: "row",
    alignItems: "center",
    gap: v2Space.sm,
    minHeight: 72,
    paddingHorizontal: v2Space.md,
    paddingVertical: v2Space.sm,
  },
  guestCopy: {
    flex: 1,
    gap: 2,
  },
  guestTitle: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "700",
  },
  signIn: {
    minHeight: 32,
    paddingHorizontal: v2Space.sm,
    borderRadius: v2Shape.pill,
    justifyContent: "center",
  },
  signInText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "700",
  },
  summary: {
    flexDirection: "row",
    alignItems: "center",
    gap: v2Space.sm,
    minHeight: 72,
    paddingHorizontal: v2Space.md,
    paddingVertical: v2Space.sm,
  },
  figures: {
    flex: 1,
    gap: 2,
  },
  caption: {
    fontSize: 13,
    lineHeight: 18,
  },
  amount: {
    fontSize: 22,
    lineHeight: 28,
    fontWeight: "800",
    fontVariant: ["tabular-nums"],
  },
  pendingAmount: {
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
  },
  divider: {
    height: 1,
    marginHorizontal: v2Space.md,
  },
  actions: {
    flexDirection: "row",
    paddingHorizontal: v2Space.xs,
    paddingVertical: v2Space.xs,
  },
  action: {
    flex: 1,
  },
  actionContent: {
    alignItems: "center",
    gap: 4,
    minHeight: 60,
    justifyContent: "center",
  },
  actionIcon: {
    width: 36,
    height: 36,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  actionLabel: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
  },
  unavailable: {
    gap: v2Space.xs,
    padding: v2Space.md,
  },
  unavailableRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: v2Space.xs,
  },
  unavailableText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
  },
  retryBox: {
    alignSelf: "flex-start",
  },
  retry: {
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: v2Space.md,
    borderRadius: v2Shape.pill,
  },
  retryText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
  },
});
