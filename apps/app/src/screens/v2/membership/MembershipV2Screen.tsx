import { Redirect, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import {
  Linking,
  Platform,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import type { GoGoPassPaywallSurface } from "@gogocash/analytics-schema";

import { detectLineMiniAppRuntime } from "@mobile/account/lineAppSignInCompleteness";
import {
  clearGoGoPassEntrySurface,
  peekGoGoPassEntrySurface,
  trackGoGoPassManageOpened,
  trackGoGoPassPaywallViewed,
  trackGoGoPassPeriodToggled,
  trackGoGoPassPurchaseStarted,
} from "@mobile/billing/gogopassTelemetry";
import type { GoGoPassBillingPeriod } from "@mobile/billing/revenuecatClient.types";
import { useGoGoPassChromeAnswer } from "@mobile/billing/useGoGoPassChromeAnswer";
import { useGoGoPassPurchase } from "@mobile/billing/useGoGoPassPurchase";
import { useGoGoPassValuePreview } from "@mobile/billing/useGoGoPassValuePreview";
import { AccountPageShell } from "@mobile/components/AccountPageShell";
import { CustomerFaqAccordion } from "@mobile/components/CustomerFaqAccordion";
import { GoGoPassMark } from "@mobile/components/GoGoPassMark";
import { SpringPressable } from "@mobile/components/SpringPressable";
import { SectionHeaderV2 } from "@mobile/components/v2/SectionHeaderV2";
import { ShimmerBlock } from "@mobile/components/v2/ShimmerBlock";
import { isGoGoPassEnabled } from "@mobile/config/featureFlags";
import { membershipFaqItemsForPlatform } from "@mobile/design/faqCatalog";
import { mobileShellLayout } from "@mobile/design/webDesignParity";
import { useActiveLocale, useCopy } from "@mobile/i18n/useCopy";
import { playHaptic } from "@mobile/lib/hapticMoment";
import { requestLegalAcceptancePrompt } from "@mobile/legal/legalAcceptanceRecheck";
import { Text } from "@mobile/theme/AppText";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { ChevronLeft } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { v2Shape, v2Space, v2Surfaces, v2Type } from "@mobile/theme/v2Tokens";

import { MembershipBenefitsCard } from "./MembershipBenefitsCard";
import { MembershipLegalLinks } from "./MembershipLegalLinks";
import { MembershipManageCard } from "./MembershipManageCard";
import {
  resolveMembershipActiveCopy,
  resolveMembershipBenefitLines,
  resolveMembershipChromeGate,
  resolveMembershipErrorNotice,
  resolveMembershipPlanPresentation,
  resolveMembershipPlatform,
  resolveMembershipStateCopy,
  resolveMembershipValueCard,
  resolveMembershipView,
  type MembershipLastAction,
  type MembershipStateAction,
} from "./membershipPaywallModel";
import { MembershipPlanCard } from "./MembershipPlanCard";
import { MembershipPlanChangeSection, MembershipPlanChangeSheet } from "./MembershipPlanChange";
import {
  resolveMembershipPlanChange,
  resolveMembershipPlanChangeErrorNotice,
  resolveMembershipPlanChangeOutcomeNotice,
  shouldLoadMembershipPlanChangeOffering,
  type MembershipPlanChangeConfirm,
  type MembershipPlanChangeOutcome,
} from "./membershipPlanChangeModel";
import { MembershipInlineNotice, MembershipStateCard } from "./MembershipStateCard";
import { MembershipValueCard } from "./MembershipValueCard";
import { useMembershipOffering } from "./useMembershipOffering";

/**
 * The trial timeline's "we remind you" step promises a push and in-app
 * message (slice C2). It stays off until that reminder actually ships, so the
 * paywall never promises a message nobody sends.
 */
const TRIAL_REMINDER_LIVE = false;

type LocalNotice = "manage_failed" | "terms_unavailable";

/** The paywall's actions plus the manage view's plan change (slice B3). */
type ScreenAction = MembershipLastAction | "plan_change";

/**
 * v2 GoGoPass paywall and manage view at `/membership` (brief section 3).
 *
 * Layout: header -> personal value card (real history only) -> benefits with
 * caps -> period toggle and plan card -> trial timeline (eligible only) ->
 * disclosure -> CTA -> Restore · Terms of Use · Privacy Notice -> FAQ.
 *
 * Purchasing never leaves the app's own controller (`useGoGoPassPurchase`):
 * server admission, identity and price guards and reconciliation stay in
 * one place. This screen reads prices from the store offering and renders
 * the server's decisions; it does not decide who may buy.
 *
 * Gates, outermost first: the fail-closed build flag (redirect), then for
 * anyone not already paying the market's app-chrome `feature.gogopass`
 * (runtime hide, country and cohort gate; only a real answer counts, never
 * the compiled default), then the server's admission. A paying member always
 * reaches the manage view.
 */
export function MembershipV2Screen() {
  const tc = useCopy();
  const locale = useActiveLocale();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const styles = useThemedStyles(createMembershipV2ScreenStyles);
  const isDesktop = width >= mobileShellLayout.desktopBreakpoint;
  const platform = resolveMembershipPlatform(Platform.OS);
  const inLineMiniApp = detectLineMiniAppRuntime();
  const chromeGate = resolveMembershipChromeGate(useGoGoPassChromeAnswer());

  const billing = useGoGoPassPurchase();
  const status = billing.status;
  const storeSheetOpen = billing.phase === "purchasing" || billing.phase === "restoring";
  const operationRunning =
    storeSheetOpen || billing.phase === "changing_plan" || billing.phase === "managing";
  // An active member who can switch plans in this store needs the store
  // prices too: the target plan's price and the saving come only from there.
  const planChangePrices =
    !inLineMiniApp &&
    shouldLoadMembershipPlanChangeOffering({
      platform,
      status,
      supportsPlanChange: billing.supportsPlanChange,
    });
  const offering = useMembershipOffering({
    allowedProductIds: status?.allowedProductIds ?? [],
    enabled:
      (!inLineMiniApp &&
        chromeGate === "live" &&
        status?.isActive !== true &&
        (billing.canPurchase || storeSheetOpen)) ||
      planChangePrices,
    ownerKey: status?.appUserId ?? null,
    prepare: billing.preparePaywall,
  });

  const [requestedPeriod, setRequestedPeriod] = useState<GoGoPassBillingPeriod>("monthly");
  const [now] = useState(() => new Date());
  const [justActivated, setJustActivated] = useState(false);
  const [lastAction, setLastAction] = useState<ScreenAction | null>(null);
  const [localNotice, setLocalNotice] = useState<LocalNotice | null>(null);
  const [planChangeConfirm, setPlanChangeConfirm] =
    useState<MembershipPlanChangeConfirm | null>(null);
  const [planChangeResult, setPlanChangeResult] = useState<{
    readonly outcome: MembershipPlanChangeOutcome;
    readonly target: GoGoPassBillingPeriod;
  } | null>(null);
  const actionLock = useRef(false);
  // Analytics (slice B5): the entry that opened this paywall, read once, and
  // cleared on leaving so a later deep link counts as direct. One view event
  // per visit, however often the offering reloads.
  const [entrySurface] = useState(peekGoGoPassEntrySurface);
  const paywallViewed = useRef(false);
  useEffect(() => clearGoGoPassEntrySurface, []);

  const runAction = useCallback(
    async (action: ScreenAction, work: () => Promise<void>) => {
      if (actionLock.current) return;
      actionLock.current = true;
      setLastAction(action);
      setLocalNotice(null);
      setPlanChangeResult(null);
      try {
        await work();
      } finally {
        actionLock.current = false;
      }
    },
    [],
  );

  const gogopassEnabled = isGoGoPassEnabled();
  const view = resolveMembershipView({
    canPurchase: billing.canPurchase,
    chromeGate,
    inLineMiniApp,
    now: Date.now(),
    offering: offering.state,
    phase: billing.phase,
    platform,
    status,
    supportsManageSubscription: billing.supportsManageSubscription,
    unavailableReason: billing.unavailableReason,
  });
  // Slice A5: the member's own history, read only once they can buy and the
  // store prices are up; null (none, malformed, failed) means no card.
  const valuePreview = useGoGoPassValuePreview(
    gogopassEnabled && view.kind === "purchasable",
  );

  // Flag guard below the hooks so hook order stays unconditional. Hidden
  // builds bounce to the profile hub, exactly like the retired landing did.
  if (!gogopassEnabled) {
    return <Redirect href="/profile" />;
  }

  const presentation =
    view.kind === "purchasable"
      ? resolveMembershipPlanPresentation({
          benefits: status?.benefits,
          locale,
          now,
          offering: view.offering,
          platform,
          reminderEnabled: TRIAL_REMINDER_LIVE,
          requested: requestedPeriod,
          tc,
          trialFeeWaiverAllowance: status?.trialFeeWaiverAllowance,
        })
      : null;
  const errorNotice =
    lastAction === "plan_change"
      ? resolveMembershipPlanChangeErrorNotice(tc, billing.errorCode)
      : resolveMembershipErrorNotice(tc, billing.errorCode, lastAction);
  const planChange =
    view.kind === "active"
      ? resolveMembershipPlanChange({
          locale,
          manageAvailable: view.manage === "customer_center" || view.manage === "management_url",
          offering: offering.state,
          platform,
          status,
          supportsPlanChange: billing.supportsPlanChange,
          tc,
        })
      : ({ kind: "hidden" } as const);
  const planChangeOutcome = planChangeResult
    ? resolveMembershipPlanChangeOutcomeNotice({
        locale,
        outcome: planChangeResult.outcome,
        status,
        target: planChangeResult.target,
        tc,
      })
    : null;
  const valueCard =
    view.kind === "purchasable"
      ? resolveMembershipValueCard({
          monthly: view.offering.monthly,
          preview: valuePreview.preview,
          tc,
        })
      : null;
  const benefitLines = resolveMembershipBenefitLines(tc, status?.benefits);
  const busy = billing.phase !== "ready" && billing.phase !== "error";

  const goBack = () => {
    if (router.canGoBack()) router.back();
    else router.replace("/profile");
  };
  const purchase = () =>
    void runAction("purchase", async () => {
      if (!presentation) return;
      trackGoGoPassPurchaseStarted({
        period: presentation.selected,
        trial: presentation.plan.trial !== null,
      });
      const outcome = await billing.purchaseWithOutcome(presentation.selected);
      if (outcome === "active") {
        setJustActivated(true);
        playHaptic("saveLanded");
      }
    });
  const restore = () =>
    void runAction("restore", async () => {
      if (await billing.restore()) playHaptic("saveLanded");
    });
  const checkStatus = () =>
    void runAction("status", async () => {
      await billing.reconcile();
    });
  const retryStatus = () =>
    void runAction("status", async () => {
      await billing.refresh();
    });
  const manage = () =>
    void runAction("manage", async () => {
      if (view.kind !== "active") return;
      if (view.manage === "customer_center") {
        await billing.manageSubscription();
        return;
      }
      if (view.managementUrl) {
        try {
          await Linking.openURL(view.managementUrl);
          // Customer Center reports its own open (useGoGoPassPurchase).
          trackGoGoPassManageOpened(status?.store);
        } catch {
          setLocalNotice("manage_failed");
        }
      }
    });
  const openPlanChange = () => {
    if (planChange.kind !== "offer" || busy) return;
    setPlanChangeResult(null);
    setPlanChangeConfirm(planChange.confirm);
  };
  const confirmPlanChange = () => {
    const confirm = planChangeConfirm;
    // Close first: the store's own sheet takes over from here.
    setPlanChangeConfirm(null);
    if (!confirm) return;
    void runAction("plan_change", async () => {
      const outcome = await billing.changePlanWithOutcome(confirm.target);
      if (outcome === "error") return;
      setPlanChangeResult({ outcome, target: confirm.target });
      if (outcome === "changed" || outcome === "scheduled") playHaptic("saveLanded");
    });
  };
  const reviewTerms = () => {
    setLocalNotice(null);
    if (requestLegalAcceptancePrompt() === 0) setLocalNotice("terms_unavailable");
  };
  const stateActions: Record<MembershipStateAction, { label: string; run: () => void }> = {
    check_status: { label: tc("Check membership status"), run: checkStatus },
    retry_offering: { label: tc("Try again"), run: offering.retry },
    retry_status: { label: tc("Try again"), run: retryStatus },
    review_terms: { label: tc("Review Terms"), run: reviewTerms },
  };

  const stateCopy = resolveMembershipStateCopy({ locale, tc, view });
  const stateAction = stateCopy?.action ? stateActions[stateCopy.action] : null;
  const showStandaloneNotice =
    errorNotice !== null && view.kind !== "purchasable" && view.kind !== "status_error";
  // The capability, not "can restore now": the link stays mounted (disabled,
  // "Restoring…") through its own restore instead of vanishing under focus.
  const showRestore =
    billing.restoreCapable && view.kind !== "active" && view.kind !== "loading";

  return (
    <AccountPageShell
      activeRouteId="profile"
      contentEdgeToEdge={!isDesktop}
      onRefresh={async () => {
        // Mid-operation, a reload would re-prepare the store SDK under the
        // open sheet (the native client refuses a purchase while that
        // configuration is pending) and swap the plan card for a closed
        // state. The operation re-reads the status itself when it ends.
        if (actionLock.current || operationRunning) return;
        await billing.refresh();
        offering.retry();
      }}
      showTitle={false}
      title={tc("GoGoPass")}
    >
      <View
        style={[
          styles.page,
          {
            backgroundColor: surfaces.page,
            paddingTop: isDesktop ? v2Space.md : insets.top + v2Space.xs,
          },
          isDesktop ? null : styles.pagePhone,
        ]}
        testID="membership-v2-screen"
      >
        <View style={styles.content}>
          <View style={styles.header}>
            {isDesktop ? null : (
              <SpringPressable
                accessibilityLabel={`${tc("Back")}: ${tc("GoGoPass")}`}
                accessibilityRole="button"
                contentStyle={[styles.back, { backgroundColor: colors.fieldMuted }]}
                onPress={goBack}
                pressScale={motion.scale.tabIconPress}
              >
                <ChevronLeft color={surfaces.inkStrong} size={22} />
              </SpringPressable>
            )}
            <View style={styles.titleBlock}>
              <View style={styles.titleRow}>
                <GoGoPassMark marginLeft={0} size={22} tier="gogopass" />
                <Text accessibilityRole="header" style={styles.title}>
                  {tc("GoGoPass")}
                </Text>
              </View>
              <Text style={styles.subtitle}>
                {tc("Save on withdrawal fees and boost your rewards.")}
              </Text>
            </View>
          </View>

          {view.kind === "loading" ? (
            <View accessibilityLabel={tc("Checking your GoGoPass status…")} style={styles.stack}>
              <ShimmerBlock height={132} radius={v2Shape.card} />
              <ShimmerBlock height={260} radius={v2Shape.card} />
            </View>
          ) : (
            <View style={styles.stack}>
              {valueCard ? <MembershipValueCard copy={valueCard} /> : null}

              {view.kind !== "active" ? (
                <View style={styles.section}>
                  <SectionHeaderV2 title={tc("What you get")} />
                  <MembershipBenefitsCard
                    lines={benefitLines}
                    note={presentation?.benefitsNote ?? null}
                  />
                </View>
              ) : null}

              {view.kind === "active" ? (
                <MembershipManageCard
                  busy={busy}
                  copy={resolveMembershipActiveCopy({ justActivated, locale, tc, view })}
                  onCheckStatus={checkStatus}
                  onManage={manage}
                  view={view}
                >
                  <MembershipPlanChangeSection
                    busy={busy}
                    onCheckStatus={checkStatus}
                    onOpen={openPlanChange}
                    outcome={planChangeOutcome}
                    view={planChange}
                  />
                </MembershipManageCard>
              ) : null}

              {/* Reported once the value preview has answered, so
                  value_card_shown is what the member actually saw. */}
              {presentation && valuePreview.settled ? (
                <PaywallViewedBeacon
                  onceRef={paywallViewed}
                  surface={entrySurface}
                  trialEligible={presentation.plan.trial !== null}
                  valueCardShown={valueCard !== null}
                />
              ) : null}

              {presentation ? (
                <MembershipPlanCard
                  busy={billing.phase === "purchasing"}
                  disabled={busy}
                  notice={errorNotice}
                  onCheckStatus={checkStatus}
                  onPurchase={purchase}
                  onSelectPeriod={(period) => {
                    if (period !== presentation.selected) trackGoGoPassPeriodToggled(period);
                    setRequestedPeriod(period);
                  }}
                  presentation={presentation}
                />
              ) : null}

              {view.kind === "offering_loading" ? (
                <ShimmerBlock height={260} radius={v2Shape.card} testID="membership-v2-plan-loading" />
              ) : null}

              {stateCopy ? (
                <MembershipStateCard
                  actionBusy={busy}
                  actionLabel={stateAction?.label ?? null}
                  copy={stateCopy}
                  onAction={stateAction?.run ?? null}
                />
              ) : null}

              {showStandaloneNotice && errorNotice ? (
                <MembershipInlineNotice notice={errorNotice} onCheckStatus={checkStatus} />
              ) : null}
              {localNotice ? (
                <Text accessibilityLiveRegion="polite" style={styles.localNotice}>
                  {localNotice === "terms_unavailable"
                    ? tc("We could not open the Terms right now. Please try again in a moment.")
                    : tc("Could not open subscription management. Please try again.")}
                </Text>
              ) : null}
            </View>
          )}

          <MembershipLegalLinks
            onOpen={(href) => router.push(href as never)}
            onRestore={showRestore ? restore : null}
            restoreBusy={billing.phase === "restoring"}
            restoreDisabled={busy}
          />

          <View style={styles.section}>
            <SectionHeaderV2 title={tc("Billing & membership FAQ")} />
            <CustomerFaqAccordion items={membershipFaqItemsForPlatform(Platform.OS)} />
          </View>
        </View>
        {planChangeConfirm && view.kind === "active" ? (
          <MembershipPlanChangeSheet
            confirm={planChangeConfirm}
            onCancel={() => setPlanChangeConfirm(null)}
            onConfirm={confirmPlanChange}
          />
        ) : null}
      </View>
    </AccountPageShell>
  );
}

/**
 * Reports `gogopass_paywall_viewed` the first time store prices are on
 * screen. Rendered only with a plan presentation; `onceRef` belongs to the
 * screen, so an offering reload that remounts this never counts twice.
 */
function PaywallViewedBeacon({
  onceRef,
  surface,
  trialEligible,
  valueCardShown,
}: {
  readonly onceRef: RefObject<boolean>;
  readonly surface: GoGoPassPaywallSurface;
  readonly trialEligible: boolean;
  readonly valueCardShown: boolean;
}) {
  useEffect(() => {
    if (onceRef.current) return;
    onceRef.current = true;
    trackGoGoPassPaywallViewed({ surface, trialEligible, valueCardShown });
  }, [onceRef, surface, trialEligible, valueCardShown]);
  return null;
}

function createMembershipV2ScreenStyles(colors: ThemeColors) {
  const surfaces = v2Surfaces(colors);
  return StyleSheet.create({
    page: {
      flexGrow: 1,
    },
    pagePhone: {
      paddingBottom: mobileShellLayout.bottomNavClearance + v2Space.lg,
    },
    content: {
      alignSelf: "center",
      gap: v2Space.module,
      maxWidth: 640,
      paddingHorizontal: v2Space.gutter,
      width: "100%",
    },
    header: {
      alignItems: "flex-start",
      flexDirection: "row",
      gap: v2Space.sm,
    },
    back: {
      alignItems: "center",
      borderRadius: v2Shape.pill,
      height: 44,
      justifyContent: "center",
      width: 44,
    },
    titleBlock: {
      flex: 1,
      gap: v2Space.xxs,
    },
    titleRow: {
      alignItems: "center",
      flexDirection: "row",
      gap: v2Space.xs,
    },
    title: {
      ...v2Type.display,
      color: surfaces.inkStrong,
    },
    subtitle: {
      ...v2Type.body,
      color: colors.muted,
    },
    stack: {
      gap: v2Space.md,
    },
    section: {
      gap: v2Space.sm,
    },
    localNotice: {
      ...v2Type.caption,
      color: colors.danger,
    },
  });
}
