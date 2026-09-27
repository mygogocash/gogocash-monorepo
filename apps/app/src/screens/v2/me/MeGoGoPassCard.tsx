import { useEffect, useState } from "react";
import { Platform, StyleSheet, View, type LayoutChangeEvent } from "react-native";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withTiming,
} from "react-native-reanimated";

import {
  trackGoGoPassEntryTapped,
  trackGoGoPassEntryViewed,
} from "@mobile/billing/gogopassTelemetry";
import { LinearGradientFill } from "@mobile/components/GradientFill";
import { SpringPressable } from "@mobile/components/SpringPressable";
import { ShimmerBlock } from "@mobile/components/v2/ShimmerBlock";
import { SurfaceCard } from "@mobile/components/v2/SurfaceCard";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { useActiveLocale, useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { pickThemed } from "@mobile/theme/colorPalettes";
import { elevationCss } from "@mobile/theme/elevation";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { AlertCircle, Check, ChevronRight, Sparkles } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { timingConfig } from "@mobile/theme/reanimatedMotion";
import { v2Shape, v2Surfaces } from "@mobile/theme/v2Tokens";

import {
  formatMeDate,
  meGoGoPassSurface,
  type MeBenefitLine,
  type MeGoGoPassView,
} from "./meV2Model";

/** Brand name: never passed through tc(). */
const BRAND = "GoGoPass";
const SHEEN_WIDTH = 72;
/** The sheen plays once per app session, like the page entrance. */
let sheenPlayed = false;

/** Test hook: let the next mount play the sheen again. */
export function resetMeGoGoPassSheen(): void {
  sheenPlayed = false;
}

/** Store names are brands: never passed through tc(). */
const STORE_NAMES = { app_store: "App Store", play_store: "Google Play" } as const;

/*
 * GoGoPass membership card (Gojek PLUS status card + Grab VIP palette), fed
 * only by the GET /customer-billing/gogopass response via resolveMeGoGoPassView
 * (brief section 2). One pressable per card; the whole state is its label.
 * - active: gold "Active" pill, up to two benefit lines while benefits apply,
 *   then the renew date (or a store-deferred plan change date).
 * - trial: gold "Free trial" pill and the trial end date.
 * - cancelled: still active, "Benefits continue until {date}" + Resubscribe.
 * - billingIssue: warning card, "Fix payment in {store}".
 * - winback: the end date and Rejoin (30 days after expiry, never a trial).
 * - promo: admission open; one benefit line, no price (the store owns it).
 * - loading: a shape-matched skeleton; error: a compact retry row.
 * - hidden: renders nothing. Never a tier or XP bar.
 * One diagonal sheen crosses a member card once per session.
 * 200% text: no line is clamped. The dates are the facts these lines exist
 * to show, so the card grows rather than ellipsize them (Thai and Vietnamese
 * run longer too). Green CTAs use the one v2 label token, colors.onPrimary.
 */
export function MeGoGoPassCard({
  onOpen,
  onRetry,
  view,
}: {
  readonly onOpen: () => void;
  readonly onRetry: () => void;
  readonly view: MeGoGoPassView;
}) {
  const { colors } = useTheme();
  const tc = useCopy();
  const locale = useActiveLocale();
  const dated = (template: string, iso: string | null): string => {
    const date = iso ? formatMeDate(iso, locale) : "";
    return date ? tc(template, { date }) : "";
  };
  // Analytics (slice B5): only the offer states are a GoGoPass entry. A
  // member's own card opens the manage view, which is not the funnel.
  const offer = view.kind === "promo" || view.kind === "winback";
  useEffect(() => {
    if (offer) trackGoGoPassEntryViewed("me_card");
  }, [offer, view.kind]);
  const openOffer = () => {
    trackGoGoPassEntryTapped("me_card");
    onOpen();
  };

  switch (view.kind) {
    case "hidden":
      return null;
    case "loading":
      return (
        <View
          accessibilityLabel={tc("Checking your GoGoPass status…")}
          accessibilityRole="progressbar"
          testID="me-v2-gogopass-loading"
        >
          <ShimmerBlock height={128} radius={v2Shape.card} />
        </View>
      );
    case "error":
      return (
        <SurfaceCard style={styles.errorCard} testID="me-v2-gogopass-error">
          <AlertCircle color={colors.muted} size={20} />
          <Text style={[styles.errorText, { color: colors.ink }]}>
            {tc("Couldn't check GoGoPass status")}
          </Text>
          <SpringPressable
            accessibilityLabel={tc("Try again")}
            accessibilityRole="button"
            contentStyle={styles.retryContent}
            onPress={onRetry}
            pressScale={motion.scale.press}
          >
            <Text style={[styles.retryText, { color: colors.accentSoft }]}>{tc("Try again")}</Text>
          </SpringPressable>
        </SurfaceCard>
      );
    case "promo":
      return (
        <OfferCard
          benefits={view.benefits}
          cta={tc("See benefits")}
          lead=""
          onOpen={openOffer}
          testID="me-v2-gogopass-promo"
        />
      );
    case "winback":
      return (
        <OfferCard
          benefits={view.benefits}
          cta={tc("Rejoin")}
          lead={dated("Your GoGoPass ended on {date}", view.endedIso)}
          onOpen={openOffer}
          testID="me-v2-gogopass-winback"
        />
      );
    case "billingIssue":
      return (
        <BillingIssueCard
          cta={
            view.store === "app_store" || view.store === "play_store"
              ? tc("Fix payment in {store}", { store: STORE_NAMES[view.store] })
              : tc("Update payment method")
          }
          external={view.manageUrl !== null}
          onOpen={onOpen}
        />
      );
    case "trial":
      return (
        <MemberCard
          benefits={[]}
          onOpen={onOpen}
          pill={tc("Free trial")}
          status={dated("Free trial ends on {date}", view.endsIso)}
          testID="me-v2-gogopass-trial"
        />
      );
    case "cancelled":
      return (
        <MemberCard
          benefits={[]}
          cta={tc("Resubscribe")}
          onOpen={onOpen}
          pill={tc("Active")}
          status={
            dated("Benefits continue until {date}", view.endsIso) || tc("Auto-renew is off")
          }
          testID="me-v2-gogopass-cancelled"
        />
      );
    case "active":
      return (
        <MemberCard
          benefits={view.benefits}
          onOpen={onOpen}
          pill={tc("Active")}
          status={
            view.pendingChangeIso
              ? dated("Your plan changes on {date}", view.pendingChangeIso)
              : dated("Renews on {date}", view.renewsIso)
          }
          testID="me-v2-gogopass-active"
        />
      );
  }
}

function BenefitLines({
  benefits,
  checkColor,
  textColor,
}: {
  readonly benefits: readonly MeBenefitLine[];
  readonly checkColor: string;
  readonly textColor: string;
}) {
  const tc = useCopy();
  if (benefits.length === 0) return null;
  return (
    <View style={styles.benefits}>
      {benefits.map((line) => (
        <View key={line.template} style={styles.benefitRow}>
          <Check color={checkColor} size={16} weight="bold" />
          <Text style={[styles.benefitText, { color: textColor }]}>
            {tc(line.template, line.values)}
          </Text>
        </View>
      ))}
    </View>
  );
}

/** Deep-green member surface: active, trial and cancelled-still-active. */
function MemberCard({
  benefits,
  cta,
  onOpen,
  pill,
  status,
  testID,
}: {
  readonly benefits: readonly MeBenefitLine[];
  readonly cta?: string;
  readonly onOpen: () => void;
  readonly pill: string;
  readonly status: string;
  readonly testID: string;
}) {
  const { colors } = useTheme();
  const tc = useCopy();
  const surface = meGoGoPassSurface(colors);
  const benefitText = benefits.map((line) => tc(line.template, line.values));
  const label = [BRAND, pill, ...benefitText, status, cta].filter(Boolean).join(", ");

  return (
    <SpringPressable
      accessibilityLabel={label}
      accessibilityRole="button"
      contentStyle={[
        styles.card,
        {
          // Flat fallback under the SVG so white text never sits on white
          // if the gradient has not sized yet.
          backgroundColor: surface.gradient[0][1],
          boxShadow: colors.isDark ? "none" : elevationCss(colors, "raised"),
        },
      ]}
      onPress={onOpen}
      pressScale={motion.scale.press}
      testID={testID}
    >
      <LinearGradientFill direction="diagonal135" stops={surface.gradient} />
      <CardDecor bubble={surface.bubble} sparkle={surface.gold} />
      <OneShotSheen color={surface.sheen} />
      <View style={styles.topRow}>
        <View style={styles.brandRow}>
          <Sparkles color={surface.gold} size={18} weight="fill" />
          <Text style={[styles.brand, { color: surface.text }]}>{BRAND}</Text>
        </View>
        <View style={[styles.pill, { backgroundColor: surface.gold }]}>
          <Text style={[styles.pillText, { color: surface.onGold }]}>{pill}</Text>
        </View>
      </View>
      <BenefitLines benefits={benefits} checkColor={surface.gold} textColor={surface.text} />
      <View style={styles.bottomRow}>
        <Text style={[styles.renewal, { color: surface.textSoft }]}>
          {status}
        </Text>
        {cta ? null : <ChevronRight color={surface.text} size={18} />}
      </View>
      {cta ? (
        <View style={[styles.cta, { backgroundColor: surface.gold }]}>
          <Text style={[styles.ctaText, { color: surface.onGold }]}>{cta}</Text>
        </View>
      ) : null}
    </SpringPressable>
  );
}

/** Soft-green offer surface: promo and the 30-day win-back. No price, no trial. */
function OfferCard({
  benefits,
  cta,
  lead,
  onOpen,
  testID,
}: {
  readonly benefits: readonly MeBenefitLine[];
  readonly cta: string;
  readonly lead: string;
  readonly onOpen: () => void;
  readonly testID: string;
}) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const tc = useCopy();
  const label = [BRAND, lead, ...benefits.map((line) => tc(line.template, line.values)), cta]
    .filter(Boolean)
    .join(", ");
  return (
    <SpringPressable
      accessibilityLabel={label}
      accessibilityRole="button"
      contentStyle={[styles.card, { backgroundColor: colors.primarySoft }]}
      onPress={onOpen}
      pressScale={motion.scale.press}
      testID={testID}
    >
      <CardDecor bubble={colors.isDark ? "rgba(255, 255, 255, 0.06)" : "rgba(255, 255, 255, 0.55)"} sparkle={colors.accentSoft} />
      <View style={styles.brandRow}>
        <Sparkles color={colors.accentSoft} size={18} weight="fill" />
        <Text style={[styles.brand, { color: surfaces.inkStrong }]}>{BRAND}</Text>
      </View>
      {lead ? (
        <Text style={[styles.bodyText, { color: colors.ink }]}>
          {lead}
        </Text>
      ) : null}
      <BenefitLines benefits={benefits} checkColor={colors.accentSoft} textColor={colors.ink} />
      <View style={[styles.cta, { backgroundColor: colors.primary }]}>
        <Text style={[styles.ctaText, { color: colors.onPrimary }]}>{cta}</Text>
      </View>
    </SpringPressable>
  );
}

/**
 * The renewal failed but the store still honours the membership (billing
 * issue or grace period). Warning text on its own soft surface, one action.
 */
function BillingIssueCard({
  cta,
  external,
  onOpen,
}: {
  readonly cta: string;
  readonly external: boolean;
  readonly onOpen: () => void;
}) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const tc = useCopy();
  const title = tc("Payment issue");
  const body = tc("We couldn't renew your membership. Update your payment to keep your benefits.");
  return (
    <SpringPressable
      accessibilityLabel={[BRAND, title, body, cta].join(", ")}
      accessibilityRole={external ? "link" : "button"}
      contentStyle={[styles.card, { backgroundColor: colors.warningSoft }]}
      onPress={onOpen}
      pressScale={motion.scale.press}
      testID="me-v2-gogopass-billing-issue"
    >
      <View style={styles.brandRow}>
        <AlertCircle color={colors.warning} size={18} weight="fill" />
        <Text style={[styles.brand, { color: surfaces.inkStrong }]}>{BRAND}</Text>
      </View>
      <View style={styles.issueText}>
        {/* Light warning on warningSoft is 3.98:1 (theme-token-contrast pins
            it as a known shortfall), under AA for this 15px title. The icon
            and the fill carry the warning tone; the words stay readable. */}
        <Text
          style={[
            styles.issueTitle,
            { color: pickThemed(colors, surfaces.inkStrong, colors.warning) },
          ]}
        >
          {title}
        </Text>
        <Text style={[styles.bodyText, { color: colors.ink }]}>{body}</Text>
      </View>
      <View style={[styles.cta, { backgroundColor: colors.primary }]}>
        <Text style={[styles.ctaText, { color: colors.onPrimary }]}>{cta}</Text>
      </View>
    </SpringPressable>
  );
}

/** Soft circles and one sparkle, top-right: decoration only, never service icons. */
function CardDecor({ bubble, sparkle }: { readonly bubble: string; readonly sparkle: string }) {
  return (
    <View
      accessibilityElementsHidden
      aria-hidden
      importantForAccessibility="no-hide-descendants"
      style={[StyleSheet.absoluteFill, { pointerEvents: "none" }]}
    >
      <View style={[styles.bubbleLarge, { backgroundColor: bubble }]} />
      <View style={[styles.bubbleSmall, { backgroundColor: bubble }]} />
      <View style={styles.sparkle}>
        <Sparkles color={sparkle} size={14} weight="fill" />
      </View>
    </View>
  );
}

/**
 * One diagonal band crossing the card after the entrance, once per session.
 * Transform only, on the UI thread; skipped entirely under Reduce Motion.
 */
function OneShotSheen({ color }: { readonly color: string }) {
  const reducedMotion = useReducedMotion();
  const [play] = useState(() => !sheenPlayed);
  const [width, setWidth] = useState(0);
  const progress = useSharedValue(0);

  useEffect(() => {
    if (!play || reducedMotion || width === 0) return;
    sheenPlayed = true;
    progress.value = withDelay(
      motion.duration.emphasis,
      withTiming(1, timingConfig(motion.duration.shimmer, "standard")),
    );
  }, [play, progress, reducedMotion, width]);

  const bandStyle = useAnimatedStyle(
    () => ({
      transform: [
        { translateX: -SHEEN_WIDTH + progress.value * (width + SHEEN_WIDTH * 2) },
        { skewX: "-18deg" },
      ],
    }),
    Platform.OS === "web" ? [width] : undefined,
  );

  if (!play || reducedMotion) return null;
  return (
    <View
      accessibilityElementsHidden
      aria-hidden
      importantForAccessibility="no-hide-descendants"
      onLayout={(event: LayoutChangeEvent) => setWidth(event.nativeEvent.layout.width)}
      style={[StyleSheet.absoluteFill, { pointerEvents: "none" }]}
    >
      <Animated.View style={[styles.sheen, { backgroundColor: color }, bandStyle]} />
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    minHeight: 128,
    padding: 16,
    gap: 12,
    borderRadius: v2Shape.card,
    overflow: "hidden",
    justifyContent: "space-between",
  },
  topRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  brandRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  brand: {
    fontSize: 17,
    lineHeight: 24,
    fontWeight: "800",
  },
  pill: {
    minHeight: 24,
    paddingHorizontal: 10,
    borderRadius: v2Shape.pill,
    alignItems: "center",
    justifyContent: "center",
  },
  pillText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "700",
  },
  benefits: {
    gap: 6,
  },
  benefitRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
  },
  benefitText: {
    flex: 1,
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "600",
  },
  bottomRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    minHeight: 22,
  },
  renewal: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
  },
  cta: {
    alignSelf: "flex-start",
    minHeight: 44,
    paddingHorizontal: 18,
    borderRadius: v2Shape.pill,
    alignItems: "center",
    justifyContent: "center",
  },
  ctaText: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "700",
  },
  bubbleLarge: {
    position: "absolute",
    top: -28,
    right: -20,
    width: 112,
    height: 112,
    borderRadius: v2Shape.pill,
  },
  bubbleSmall: {
    position: "absolute",
    top: 58,
    right: 64,
    width: 28,
    height: 28,
    borderRadius: v2Shape.pill,
  },
  sparkle: {
    position: "absolute",
    top: 14,
    right: 104,
  },
  sheen: {
    position: "absolute",
    top: -20,
    bottom: -20,
    left: 0,
    width: SHEEN_WIDTH,
  },
  errorCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingLeft: 16,
    paddingRight: 8,
    minHeight: 60,
  },
  errorText: {
    flex: 1,
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "600",
  },
  retryContent: {
    minHeight: 44,
    paddingHorizontal: 12,
    justifyContent: "center",
  },
  retryText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "700",
  },
  bodyText: {
    fontSize: 15,
    lineHeight: 22,
  },
  issueText: {
    gap: 4,
  },
  issueTitle: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "700",
  },
});
