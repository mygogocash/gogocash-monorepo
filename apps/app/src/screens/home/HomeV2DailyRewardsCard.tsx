import { Link, useRouter } from "expo-router";
import { iosTextWeight } from "@mobile/design/designMixType";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
  type LayoutChangeEvent,
} from "react-native";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";

import {
  DAILY_CHECKIN_CYCLE_LENGTH,
  type DailyCheckinScheduleResponse,
  type DailyCheckinStatusResponse,
} from "@gogocash/contracts";

import { REWARDED_AD_DOUBLE_UI_FLAG } from "@mobile/ads/rewardedAdDouble";
import { rewardedAdPlatformClient } from "@mobile/ads/rewardedAdClient";
import type { RewardedAdPlatformClient } from "@mobile/ads/rewardedAdClient.types";
import { trackClientEvent } from "@mobile/analytics/bus";
import { useUiFlag } from "@mobile/analytics/uiFlags";
import { formatUpsizeEndDate } from "@mobile/api/upsizeEndDate";
import { buildLoginRedirectWithCallback } from "@mobile/auth/routeGuard";
import { SpringPressable } from "@mobile/components/SpringPressable";
import { ShimmerBlock } from "@mobile/components/v2/ShimmerBlock";
import { SparkleField, type SparkleSpec } from "@mobile/components/v2/SparkleField";
import { StatusChip } from "@mobile/components/v2/StatusChip";
import { SurfaceCard } from "@mobile/components/v2/SurfaceCard";
import { useSessionEntrance } from "@mobile/components/v2/useSessionEntrance";
import { isDailyCheckinEnabled, isRewardedAdsEnabled } from "@mobile/config/featureFlags";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { useActiveLocale, useCopy } from "@mobile/i18n/useCopy";
import { findRouteById } from "@mobile/navigation/routes";
import { DAILY_REWARDS_COPY, DAILY_REWARDS_SHARED_COPY } from "@mobile/rewards/dailyCheckin/dailyCheckinCopy";
import {
  dailyRewardsExpiryDayKey,
  dailyRewardsIneligibleCopy,
  dailyRewardsTokenLabel,
  resolveDailyRewardsCouponRow,
  resolveDailyRewardsCta,
  resolveDailyRewardsPreviewTokens,
  resolveDailyRewardsTokens,
  showsFreeWithdrawalChip,
  type DailyRewardsBoostOffer,
  type DailyRewardsBoostPhase,
  type DailyRewardsCouponRow,
  type DailyRewardsToken,
} from "@mobile/rewards/dailyCheckin/dailyCheckinModel";
import {
  useDailyCheckin,
  type DailyCheckinCelebration,
  type DailyCheckinPhase,
} from "@mobile/rewards/dailyCheckin/useDailyCheckin";
import { DailyRewardsRulesSheet } from "@mobile/screens/home/DailyRewardsRulesSheet";
import { Text } from "@mobile/theme/AppText";
import { Check, Coins, Info, Ticket } from "@mobile/theme/icons";
import { springConfig, timingConfig } from "@mobile/theme/reanimatedMotion";
import { getServiceTone } from "@mobile/theme/serviceColors";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Shape, v2Space, v2StatusTone, v2Surfaces } from "@mobile/theme/v2Tokens";
import { handOffWithdrawCoupon } from "@mobile/withdraw/withdrawCouponHandoff";

/*
 * Daily Rewards (plan: docs/superpowers/plans/2026-09-27-v2-engagement.md, A1).
 *
 * A Gojek-style 7-day check-in track (IMG_2203) for the v2 Home `quest_promo`
 * slot. Every number on it comes from the server: the schedule, today's
 * column, the boost and the coupon expiry. It pays GoGoQuest Points, so it
 * wears the quest hue; the "+N" labels stay in ink.
 *
 * Mounting: I-home renders `<HomeV2DailyRewardsCard />` in the v2
 * `quest_promo` slot when `isDailyCheckinEnabled()`, else the legacy
 * DailyBonusSection. The card owns its 16dp page gutter and unmounts itself
 * (renders null) when the flag is off, the data source is not the backend, or
 * the server kill switch answers 404, so the slot collapses.
 */

/** Text scale at which the 7-column track wraps to 4 + 3. */
const LARGE_TEXT_SCALE = 1.3;
const TOKEN = 34;
const MIN_TOKEN = 20;
const TRACK_GAP = 2;
/** Every column carries a 2dp outline (transparent unless it is today). */
const COLUMN_BORDER = 2;
const WRAP_COLUMNS = 4;
/** Window width minus what sits beside the track: gutters, card padding, card border. */
const TRACK_INSET = 2 * v2Space.gutter + 2 * v2Space.md + 2;
const COLUMN_MIN_HEIGHT = 64;
const BUTTON_HEIGHT = 44;
const INFO_SIZE = 44;
const BURST_MS = 1_200;
const BURST_MS_DAY7 = 1_700;
/** A second Use inside this window is the same tap bouncing, not a new intent. */
const USE_COUPON_REPEAT_MS = 1_000;

const BURST: readonly SparkleSpec[] = [
  { x: 0.1, y: 0.12, size: 10, tone: "goldLight" },
  { x: 0.92, y: 0.2, size: 12, tone: "goldLight" },
  { x: 0.84, y: 0.62, size: 8, tone: "shine" },
];
const BURST_DAY7: readonly SparkleSpec[] = [
  ...BURST,
  { x: 0.02, y: 0.58, size: 12, tone: "goldLight" },
  { x: 0.5, y: -0.06, size: 10, tone: "shine" },
];

export type HomeV2DailyRewardsCardProps = {
  /** Build-time ceiling; the server kill switch is the runtime brake. */
  readonly enabled?: boolean;
  /**
   * Inside a sheet that already carries the title (the design-guide Home's
   * "Check in today", owner 2026-10-18): no card, no title, no side padding,
   * and a line instead of nothing when the server has check-in switched off.
   */
  readonly embedded?: boolean;
  readonly adsEnabled?: boolean;
  readonly adClient?: RewardedAdPlatformClient;
};

export function HomeV2DailyRewardsCard({
  enabled = isDailyCheckinEnabled(),
  embedded = false,
  adsEnabled = isRewardedAdsEnabled(),
  adClient = rewardedAdPlatformClient,
}: HomeV2DailyRewardsCardProps) {
  if (!enabled) return null;
  return <DailyRewardsHost adClient={adClient} adsEnabled={adsEnabled} embedded={embedded} />;
}

function DailyRewardsHost({
  adClient,
  adsEnabled,
  embedded,
}: {
  readonly adClient: RewardedAdPlatformClient;
  readonly adsEnabled: boolean;
  readonly embedded: boolean;
}) {
  // The boost is the rewarded-ad double for today's check-in: it also waits on
  // the double's runtime UI flag (default off), like the Quest tab's offers.
  const doubleFlag = useUiFlag(REWARDED_AD_DOUBLE_UI_FLAG, false, [false, true]);
  const boostAds = adsEnabled && doubleFlag;
  const data = useDailyCheckin({ enabled: true, adsEnabled: boostAds, adClient });
  const router = useRouter();
  const lastUseAtRef = useRef<number | null>(null);
  const tc = useCopy();
  const { colors } = useTheme();
  if (data.phase === "hidden") {
    if (!embedded) return null;
    return (
      <Text role="status" style={[styles.unavailable, { color: v2StatusTone(colors, "neutral").fg }]} testID="daily-rewards-unavailable">
        {tc(DAILY_REWARDS_COPY.unavailable)}
      </Text>
    );
  }
  return (
    <DailyRewardsCardView
      embedded={embedded}
      boostOffer={data.boostOffer}
      boostPhase={data.boostPhase}
      celebration={data.celebration}
      claiming={data.claiming}
      offline={data.offline}
      onClaim={data.claim}
      onRetry={data.retry}
      onReviewTerms={data.reviewTerms}
      onUseCoupon={(code) => {
        // A double tap would push /withdraw twice: the hidden screen underneath
        // takes the one-shot code and the one on top opens without it.
        const now = Date.now();
        const last = lastUseAtRef.current;
        if (last !== null && now >= last && now - last < USE_COUPON_REPEAT_MS) return;
        lastUseAtRef.current = now;
        // No props on purpose: the code is a bearer secret (analytics-schema).
        trackClientEvent("daily_reward_coupon_use_tapped", {});
        // Never in the URL: on web the router writes it into window.location,
        // which analytics attach to every event. The withdraw screen takes the
        // code from this one-shot in-memory handoff instead.
        handOffWithdrawCoupon(code);
        router.push(findRouteById("withdraw").nativePath as never);
      }}
      onVerifyPhone={() => {
        router.push(findRouteById("profileVerifyPhone").nativePath as never);
      }}
      onWatchBoost={data.watchBoost}
      phase={data.phase}
      rulesMentionBoost={
        boostAds && adClient.supportsRewardedAd && data.status?.boost != null
      }
      schedule={data.schedule}
      status={data.status}
      termsRequired={data.termsRequired}
    />
  );
}

export type DailyRewardsCardViewProps = {
  readonly phase: Exclude<DailyCheckinPhase, "hidden">;
  /** See `HomeV2DailyRewardsCardProps.embedded`. */
  readonly embedded?: boolean;
  readonly status: DailyCheckinStatusResponse | null;
  readonly schedule: DailyCheckinScheduleResponse | null;
  readonly offline: boolean;
  readonly termsRequired: boolean;
  readonly claiming: boolean;
  readonly boostPhase: DailyRewardsBoostPhase;
  readonly boostOffer: DailyRewardsBoostOffer | null;
  readonly celebration: DailyCheckinCelebration | null;
  readonly rulesMentionBoost: boolean;
  readonly onClaim: () => void;
  readonly onWatchBoost: () => void;
  readonly onRetry: () => void;
  readonly onReviewTerms: () => void;
  readonly onUseCoupon: (code: string) => void;
  readonly onVerifyPhone: () => void;
};

/** The card for one data phase. Presentational: every decision is in the model. */
export function DailyRewardsCardView(props: DailyRewardsCardViewProps) {
  const { embedded = false, phase, status, schedule } = props;
  const tc = useCopy();
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const { style: entrance } = useSessionEntrance("home:daily-rewards");
  const [rulesOpen, setRulesOpen] = useState(false);

  const scheduleDays = status?.cycle.days ?? schedule?.days ?? null;
  const cap = status?.daily_point_cap ?? schedule?.daily_point_cap ?? null;
  const couponOffered = Boolean(
    scheduleDays?.some((day) => day.reward === "points_and_withdraw_fee_waiver"),
  );

  let body: ReactNode;
  if (phase === "loading") {
    body = <DailyRewardsLoading label={tc(DAILY_REWARDS_COPY.loading)} />;
  } else if (phase === "error") {
    body = (
      <BottomBar
        action={<SecondaryButton label={tc(DAILY_REWARDS_SHARED_COPY.tryAgain)} onPress={props.onRetry} testID="daily-rewards-retry" />}
        text={tc(props.offline ? DAILY_REWARDS_SHARED_COPY.offline : DAILY_REWARDS_COPY.loadError)}
        textRole="alert"
      />
    );
  } else if (phase === "terms") {
    body = (
      <BottomBar
        action={<PrimaryButton label={tc(DAILY_REWARDS_SHARED_COPY.reviewTerms)} onPress={props.onReviewTerms} testID="daily-rewards-review-terms" />}
        text={tc(DAILY_REWARDS_COPY.termsText)}
      />
    );
  } else if (phase === "guest") {
    body = (
      <>
        {schedule ? <DailyRewardsTrack celebration={null} tokens={resolveDailyRewardsPreviewTokens(schedule)} /> : null}
        <BottomBar action={<SignInButton label={tc(DAILY_REWARDS_SHARED_COPY.signIn)} />} text={tc(DAILY_REWARDS_COPY.guestText)} />
      </>
    );
  } else if (status) {
    body = <DailyRewardsReady {...props} status={status} />;
  } else {
    body = null;
  }

  const canExplain = scheduleDays !== null;
  const rulesButton = canExplain ? <InfoButton label={tc(DAILY_REWARDS_COPY.rulesButton)} onPress={() => setRulesOpen(true)} /> : null;
  return (
    <Animated.View style={[embedded ? null : styles.outer, entrance]}>
      {embedded ? (
        <View style={styles.card} testID="home-v2-daily-rewards">
          {rulesButton ? <View style={styles.embeddedHeader}>{rulesButton}</View> : null}
          {body}
        </View>
      ) : (
        <SurfaceCard style={styles.card} testID="home-v2-daily-rewards">
          <View style={styles.header}>
            <Text accessibilityRole="header" numberOfLines={2} style={[styles.title, { color: surfaces.inkStrong }, iosTextWeight("headline")]}>
              {tc(DAILY_REWARDS_COPY.title)}
            </Text>
            {rulesButton}
          </View>
          {body}
        </SurfaceCard>
      )}
      {canExplain ? (
        <DailyRewardsRulesSheet
          boostOffered={props.rulesMentionBoost}
          couponOffered={couponOffered}
          dailyPointCap={cap}
          days={scheduleDays}
          onClose={() => setRulesOpen(false)}
          visible={rulesOpen}
        />
      ) : null}
    </Animated.View>
  );
}

function DailyRewardsReady(props: DailyRewardsCardViewProps & { readonly status: DailyCheckinStatusResponse }) {
  const { status } = props;
  const tc = useCopy();
  const tokens = useMemo(() => resolveDailyRewardsTokens(status), [status]);
  const cta = resolveDailyRewardsCta({
    status,
    claiming: props.claiming,
    offline: props.offline,
    termsRequired: props.termsRequired,
    boostPhase: props.boostPhase,
    boostOffer: props.boostOffer,
  });
  const couponRow = resolveDailyRewardsCouponRow(status);

  let bar: ReactNode;
  switch (cta.kind) {
    case "claim":
      bar = (
        <BottomBar
          action={
            <PrimaryButton
              busy={cta.busy}
              busyLabel={tc(DAILY_REWARDS_COPY.claimBusy)}
              grow
              label={tc(DAILY_REWARDS_COPY.claim, { points: cta.points })}
              onPress={props.onClaim}
              testID="daily-rewards-claim"
            />
          }
        />
      );
      break;
    case "offline":
      bar = (
        <BottomBar
          action={<SecondaryButton label={tc(DAILY_REWARDS_SHARED_COPY.tryAgain)} onPress={props.onRetry} testID="daily-rewards-retry" />}
          text={tc(DAILY_REWARDS_SHARED_COPY.offline)}
        />
      );
      break;
    case "terms":
      bar = (
        <BottomBar
          action={<PrimaryButton label={tc(DAILY_REWARDS_SHARED_COPY.reviewTerms)} onPress={props.onReviewTerms} testID="daily-rewards-review-terms" />}
          text={tc(DAILY_REWARDS_COPY.termsText)}
        />
      );
      break;
    case "claimed":
      bar = (
        <BottomBar
          action={
            cta.boost ? (
              <SecondaryButton
                busy={cta.boost.busy}
                busyLabel={tc(DAILY_REWARDS_COPY.boostBusy)}
                label={tc(DAILY_REWARDS_COPY.watchBoost, { points: cta.boost.points })}
                onPress={props.onWatchBoost}
                testID="daily-rewards-boost"
              />
            ) : null
          }
          text={
            cta.nextPoints === null
              ? tc(DAILY_REWARDS_COPY.claimedCycleCompleteText)
              : tc(DAILY_REWARDS_COPY.claimedText, { points: cta.nextPoints })
          }
        />
      );
      break;
    case "boost_pending":
      bar = <BottomBar text={tc(DAILY_REWARDS_COPY.boostPending)} textRole="status" />;
      break;
  }

  return (
    <>
      <DailyRewardsTrack celebration={props.celebration} tokens={tokens} />
      {showsFreeWithdrawalChip(status) ? (
        <View style={styles.chipRow}>
          <StatusChip label={tc(DAILY_REWARDS_COPY.freeWithdrawalChip)} testID="daily-rewards-free-withdrawal-chip" tone="success" />
        </View>
      ) : null}
      {bar}
      {couponRow ? (
        <CouponRow
          celebration={props.celebration}
          onUseCoupon={props.onUseCoupon}
          onVerifyPhone={props.onVerifyPhone}
          row={couponRow}
        />
      ) : null}
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Track                                                               */
/* ------------------------------------------------------------------ */

/**
 * The token disc for a track this wide: 34dp, or less when seven columns
 * leave less room inside today's 2dp outline (about 30dp at a 320dp window),
 * so the disc never draws over the outline. Large text wraps to four columns.
 */
export function dailyRewardsTokenSize(trackWidth: number, wrap: boolean): number {
  const columns = wrap ? WRAP_COLUMNS : DAILY_CHECKIN_CYCLE_LENGTH;
  const gaps = wrap ? 0 : TRACK_GAP * (columns - 1);
  const inside = (trackWidth - gaps) / columns - 2 * COLUMN_BORDER;
  if (!Number.isFinite(inside)) return TOKEN;
  return Math.max(MIN_TOKEN, Math.min(TOKEN, Math.floor(inside)));
}

function DailyRewardsTrack({
  tokens,
  celebration,
}: {
  readonly tokens: readonly DailyRewardsToken[];
  readonly celebration: DailyCheckinCelebration | null;
}) {
  const { fontScale, width } = useWindowDimensions();
  const wrap = fontScale >= LARGE_TEXT_SCALE;
  // The window estimate draws the first frame; the measured track refines it.
  const [trackWidth, setTrackWidth] = useState<number | null>(null);
  const tokenSize = dailyRewardsTokenSize(trackWidth ?? width - TRACK_INSET, wrap);
  return (
    <View
      accessibilityRole="list"
      onLayout={(event: LayoutChangeEvent) => {
        const measured = event.nativeEvent.layout.width;
        if (measured > 0) setTrackWidth((prev) => (prev === measured ? prev : measured));
      }}
      style={wrap ? styles.trackWrap : styles.track}
      testID="daily-rewards-track"
    >
      {tokens.map((token) => (
        <TokenColumn
          celebration={celebration && celebration.grant.cycle_day === token.day ? celebration : null}
          key={token.day}
          token={token}
          tokenSize={tokenSize}
          wrap={wrap}
        />
      ))}
    </View>
  );
}

function TokenColumn({
  token,
  tokenSize,
  wrap,
  celebration,
}: {
  readonly token: DailyRewardsToken;
  readonly tokenSize: number;
  readonly wrap: boolean;
  readonly celebration: DailyCheckinCelebration | null;
}) {
  const tc = useCopy();
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const quest = getServiceTone(colors, "quest");
  const muted = v2StatusTone(colors, "neutral").fg;
  const reducedMotion = useReducedMotion();
  const pop = useSharedValue(1);
  const tick = useSharedValue(1);
  const [burst, setBurst] = useState(false);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const nonce = celebration?.nonce ?? 0;
  const bigDay = token.voucher;

  useEffect(() => {
    if (!nonce || reducedMotion) return;
    // Good news only: today's token springs to its check and the number ticks in.
    pop.value = bigDay ? 0.5 : 0.65;
    pop.value = withSpring(1, springConfig("bouncy"));
    tick.value = 0;
    tick.value = withTiming(1, timingConfig(320, "out"));
    setBurst(true);
    const timer = setTimeout(() => setBurst(false), bigDay ? BURST_MS_DAY7 : BURST_MS);
    return () => clearTimeout(timer);
  }, [bigDay, nonce, pop, reducedMotion, tick]);

  const popStyle = useAnimatedStyle(() => ({ transform: [{ scale: pop.value }] }));
  const tickStyle = useAnimatedStyle(() => ({
    opacity: 0.3 + 0.7 * tick.value,
    transform: [{ translateY: (1 - tick.value) * 6 }],
  }));

  const disc = token.claimed
    ? { fill: quest.solid, glyph: quest.onSolid }
    : token.today
      ? { fill: quest.tint, glyph: quest.fg }
      : { fill: surfaces.skeletonBase, glyph: muted };
  const Glyph = token.voucher ? Ticket : Coins;
  const label = dailyRewardsTokenLabel(token);

  return (
    <View
      accessibilityLabel={tc(label.template, label.values)}
      accessible
      onLayout={(event: LayoutChangeEvent) => {
        const { width, height } = event.nativeEvent.layout;
        setSize((prev) => (prev.width === width && prev.height === height ? prev : { width, height }));
      }}
      role="listitem"
      style={[
        wrap ? styles.columnWrap : styles.column,
        { borderColor: token.today ? quest.fg : "transparent" },
      ]}
      testID={`daily-rewards-token-${token.day}`}
    >
      <Animated.View
        style={[
          styles.token,
          { width: tokenSize, height: tokenSize, borderRadius: tokenSize / 2, backgroundColor: disc.fill },
          popStyle,
        ]}
        testID={`daily-rewards-token-disc-${token.day}`}
      >
        <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          {token.claimed ? (
            <Check color={disc.glyph} size={18} weight="bold" />
          ) : (
            <Glyph color={disc.glyph} size={18} weight={token.today ? "bold" : "regular"} />
          )}
        </View>
      </Animated.View>
      <Animated.View style={tickStyle}>
        <Text
          numberOfLines={1}
          style={[token.today ? styles.pointsToday : styles.points, { color: token.today ? surfaces.inkStrong : colors.ink }]}
        >
          {`+${token.points}`}
        </Text>
      </Animated.View>
      {burst ? (
        <SparkleField
          animated
          // Until the column reports its box, burst around the token itself.
          height={size.height || COLUMN_MIN_HEIGHT}
          sparkles={bigDay ? BURST_DAY7 : BURST}
          testID="daily-rewards-burst"
          width={size.width || tokenSize}
        />
      ) : null}
    </View>
  );
}

function DailyRewardsLoading({ label }: { readonly label: string }) {
  return (
    <View accessibilityLabel={label} accessibilityRole="progressbar" style={styles.loading} testID="daily-rewards-loading">
      <View style={styles.track}>
        {Array.from({ length: 7 }, (_, index) => (
          <View key={index} style={styles.loadingColumn}>
            <ShimmerBlock height={TOKEN} radius={TOKEN / 2} width={TOKEN} />
            <ShimmerBlock height={12} radius={6} width={22} />
          </View>
        ))}
      </View>
      <ShimmerBlock height={56} radius={v2Shape.pill} />
    </View>
  );
}

/* ------------------------------------------------------------------ */
/* Bottom bar and buttons                                              */
/* ------------------------------------------------------------------ */

/**
 * Large OS text (the same 1.3x line the track wraps at). One row cannot hold a
 * sentence and a button at that size: the button keeps its natural width, the
 * text column shrinks to nothing and a long label runs off the card.
 */
function useLargeText(): boolean {
  return useWindowDimensions().fontScale >= LARGE_TEXT_SCALE;
}

function BottomBar({
  text,
  action,
  textRole,
}: {
  readonly text?: string;
  readonly action?: ReactNode;
  readonly textRole?: "alert" | "status";
}) {
  const { colors } = useTheme();
  const quest = getServiceTone(colors, "quest");
  // Large text stacks the action under the text, full width.
  const stacked = useLargeText();
  return (
    <View
      style={[styles.bar, stacked ? styles.barStacked : null, { backgroundColor: quest.tint }]}
      testID="daily-rewards-bar"
    >
      {text ? (
        <Text
          {...(textRole ? { role: textRole } : null)}
          style={[styles.barText, stacked ? styles.barTextStacked : null, { color: colors.ink }, iosTextWeight("body")]}
          testID="daily-rewards-bar-text"
        >
          {text}
        </Text>
      ) : null}
      {action}
    </View>
  );
}

function useButtonColors() {
  const { colors } = useTheme();
  // Deep green under white in light (5.1:1); the dark primary pair in dark
  // (9.25:1). The brand mint under white is 2.08:1 (ShopV2ActivationBar).
  return {
    fill: colors.isDark ? colors.primaryDark : colors.accentSoft,
    ink: colors.isDark ? colors.onPrimaryDark : colors.onPrimary,
    outline: colors.controlLine,
    card: colors.card,
    text: colors.ink,
  };
}

function PrimaryButton({
  label,
  accessibilityLabel,
  onPress,
  busy = false,
  busyLabel,
  grow = false,
  testID,
}: {
  readonly label: string;
  /** A fuller spoken name when the visible label is terse; it starts with the label. */
  readonly accessibilityLabel?: string;
  readonly onPress: () => void;
  readonly busy?: boolean;
  readonly busyLabel?: string;
  readonly grow?: boolean;
  readonly testID?: string;
}) {
  const palette = useButtonColors();
  const largeText = useLargeText();
  return (
    <SpringPressable
      accessibilityLabel={busy && busyLabel ? busyLabel : (accessibilityLabel ?? label)}
      accessibilityRole="button"
      accessibilityState={{ busy, disabled: busy }}
      contentStyle={[styles.button, { backgroundColor: palette.fill }]}
      disabled={busy}
      haptic="primaryPress"
      onPress={onPress}
      // The stacked bar already stretches its action; `flex: 1` in a column would size it from zero.
      style={grow && !largeText ? styles.buttonGrow : null}
      testID={testID}
    >
      {busy ? <ActivityIndicator color={palette.ink} size="small" /> : null}
      <Text numberOfLines={largeText ? 2 : 1} style={[styles.buttonText, { color: palette.ink }, iosTextWeight("button")]}>
        {label}
      </Text>
    </SpringPressable>
  );
}

function SecondaryButton({
  label,
  onPress,
  busy = false,
  busyLabel,
  testID,
}: {
  readonly label: string;
  readonly onPress: () => void;
  readonly busy?: boolean;
  readonly busyLabel?: string;
  readonly testID?: string;
}) {
  const palette = useButtonColors();
  return (
    <SpringPressable
      accessibilityLabel={busy && busyLabel ? busyLabel : label}
      accessibilityRole="button"
      accessibilityState={{ busy, disabled: busy }}
      contentStyle={[styles.button, styles.secondary, { backgroundColor: palette.card, borderColor: palette.outline }]}
      disabled={busy}
      onPress={onPress}
      testID={testID}
    >
      {busy ? <ActivityIndicator color={palette.text} size="small" /> : null}
      <Text numberOfLines={2} style={[styles.buttonText, { color: palette.text }, iosTextWeight("button")]}>
        {label}
      </Text>
    </SpringPressable>
  );
}

function SignInButton({ label }: { readonly label: string }) {
  const palette = useButtonColors();
  const labelLines = useLargeText() ? 2 : 1;
  // Link asChild forwards style through a Slot that rejects arrays on web.
  const flat = useMemo(() => ({ ...styles.button, backgroundColor: palette.fill }), [palette.fill]);
  return (
    <Link asChild href={buildLoginRedirectWithCallback("/") as never}>
      <Pressable accessibilityLabel={label} accessibilityRole="link" style={flat} testID="daily-rewards-sign-in">
        <Text numberOfLines={labelLines} style={[styles.buttonText, { color: palette.ink }, iosTextWeight("button")]}>
          {label}
        </Text>
      </Pressable>
    </Link>
  );
}

function InfoButton({ label, onPress }: { readonly label: string; readonly onPress: () => void }) {
  const { colors } = useTheme();
  return (
    <Pressable accessibilityLabel={label} accessibilityRole="button" onPress={onPress} style={styles.info} testID="daily-rewards-info">
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <Info color={colors.ink} size={20} />
      </View>
    </Pressable>
  );
}

/* ------------------------------------------------------------------ */
/* Coupon row                                                          */
/* ------------------------------------------------------------------ */

function CouponRow({
  row,
  celebration,
  onUseCoupon,
  onVerifyPhone,
}: {
  readonly row: DailyRewardsCouponRow;
  readonly celebration: DailyCheckinCelebration | null;
  readonly onUseCoupon: (code: string) => void;
  readonly onVerifyPhone: () => void;
}) {
  const tc = useCopy();
  const locale = useActiveLocale();
  const { colors } = useTheme();
  const quest = getServiceTone(colors, "quest");
  const meta = v2StatusTone(colors, "neutral").fg;
  const reducedMotion = useReducedMotion();
  const slide = useSharedValue(1);
  const issuedNonce = celebration?.grant.coupon_issued ? celebration.nonce : 0;
  const slidNonce = useRef(0);

  useEffect(() => {
    if (!issuedNonce || issuedNonce === slidNonce.current || reducedMotion) return;
    slidNonce.current = issuedNonce;
    slide.value = 0;
    slide.value = withSpring(1, springConfig("gentle"));
  }, [issuedNonce, reducedMotion, slide]);

  const slideStyle = useAnimatedStyle(() => ({
    opacity: slide.value,
    transform: [{ translateY: (1 - slide.value) * 12 }],
  }));

  if (row.kind === "closed") {
    return (
      <Text style={[styles.caption, { color: meta }]} testID="daily-rewards-coupon-closed">
        {tc(row.status === "redeemed" ? DAILY_REWARDS_COPY.couponRedeemed : DAILY_REWARDS_COPY.couponExpired)}
      </Text>
    );
  }

  if (row.kind === "ineligible") {
    return (
      <View style={styles.couponRow} testID="daily-rewards-coupon-ineligible">
        <Text style={[styles.couponText, { color: colors.ink }, iosTextWeight("body")]}>{tc(dailyRewardsIneligibleCopy(row.reason))}</Text>
        {row.reason === "phone_unverified" ? (
          <SecondaryButton label={tc(DAILY_REWARDS_COPY.verifyPhone)} onPress={onVerifyPhone} testID="daily-rewards-verify-phone" />
        ) : null}
      </View>
    );
  }

  const dayKey = dailyRewardsExpiryDayKey(row.expiresAt);
  const date = dayKey ? (formatUpsizeEndDate(dayKey, locale) ?? dayKey) : null;
  return (
    <Animated.View style={slideStyle} testID="daily-rewards-coupon-active">
      <View style={styles.couponRow}>
        <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={[styles.couponGlyph, { backgroundColor: quest.tint }]}>
          <Ticket color={quest.fg} size={18} weight="bold" />
        </View>
        <Text style={[styles.couponText, { color: colors.ink }, iosTextWeight("body")]}>
          {date ? tc(DAILY_REWARDS_COPY.couponActive, { date }) : tc(DAILY_REWARDS_COPY.freeWithdrawalChip)}
        </Text>
        <PrimaryButton
          accessibilityLabel={tc(DAILY_REWARDS_COPY.couponUseLabel)}
          label={tc(DAILY_REWARDS_COPY.couponUse)}
          onPress={() => onUseCoupon(row.code)}
          testID="daily-rewards-coupon-use"
        />
      </View>
      {row.holdNote ? (
        <Text style={[styles.caption, { color: meta }]}>{tc(DAILY_REWARDS_COPY.couponHoldNote)}</Text>
      ) : null}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  outer: {
    paddingHorizontal: v2Space.gutter,
  },
  card: {
    gap: v2Space.sm,
    padding: v2Space.md,
  },
  embeddedHeader: {
    alignItems: "flex-end",
  },
  unavailable: {
    paddingVertical: v2Space.md,
    textAlign: "center",
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: v2Space.xs,
    marginVertical: -v2Space.xxs,
  },
  title: {
    flex: 1,
    fontSize: 17,
    lineHeight: 24,
    fontWeight: "700",
  },
  info: {
    width: INFO_SIZE,
    height: INFO_SIZE,
    alignItems: "center",
    justifyContent: "center",
    marginRight: -v2Space.xs,
  },
  track: {
    flexDirection: "row",
    gap: TRACK_GAP,
  },
  trackWrap: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "center",
    rowGap: v2Space.xs,
  },
  column: {
    flex: 1,
    alignItems: "center",
    gap: v2Space.xxs,
    minHeight: COLUMN_MIN_HEIGHT,
    paddingVertical: 6,
    borderRadius: v2Shape.logo,
    borderWidth: COLUMN_BORDER,
  },
  columnWrap: {
    width: "25%",
    alignItems: "center",
    gap: v2Space.xxs,
    minHeight: COLUMN_MIN_HEIGHT,
    paddingVertical: 6,
    borderRadius: v2Shape.logo,
    borderWidth: COLUMN_BORDER,
  },
  token: {
    width: TOKEN,
    height: TOKEN,
    borderRadius: TOKEN / 2,
    alignItems: "center",
    justifyContent: "center",
  },
  points: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
  },
  pointsToday: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "700",
  },
  loading: {
    gap: v2Space.sm,
  },
  loadingColumn: {
    flex: 1,
    alignItems: "center",
    gap: v2Space.xs,
    paddingVertical: 8,
  },
  chipRow: {
    flexDirection: "row",
    justifyContent: "flex-end",
    marginTop: -v2Space.xxs,
  },
  bar: {
    flexDirection: "row",
    alignItems: "center",
    gap: v2Space.sm,
    minHeight: 56,
    paddingVertical: 6,
    paddingLeft: v2Space.md,
    paddingRight: 6,
    borderRadius: v2Shape.card,
  },
  barText: {
    flex: 1,
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "500",
    paddingVertical: v2Space.xxs,
  },
  barStacked: {
    flexDirection: "column",
    alignItems: "stretch",
    paddingLeft: 6,
  },
  barTextStacked: {
    // In a column `flex: 1` would size the text from a zero basis; let it take its own height.
    flex: 0,
    paddingHorizontal: v2Space.md - 6,
  },
  button: {
    minHeight: BUTTON_HEIGHT,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: v2Space.xs,
    paddingHorizontal: v2Space.md,
    borderRadius: v2Shape.pill,
  },
  buttonGrow: {
    flex: 1,
  },
  secondary: {
    borderWidth: 1,
  },
  buttonText: {
    flexShrink: 1,
    textAlign: "center",
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "700",
  },
  couponRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: v2Space.sm,
  },
  couponGlyph: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  couponText: {
    flex: 1,
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "500",
  },
  caption: {
    fontSize: 13,
    lineHeight: 18,
  },
});
