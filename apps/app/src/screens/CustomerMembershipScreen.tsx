import { Link, Redirect, router } from "expo-router";
import {
  Check as CheckIcon,
  ChevronLeft as ChevronLeftIcon,
  Plus as PlusIcon,
  Sparkles as SparklesIcon,
  Wallet as WalletIcon,
} from "@mobile/theme/icons";
import { useEffect, useState } from "react";
import {
  Linking,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";

import type { GoGoPassSubscriptionStatusResponse } from "@mobile/api/billingTypes";
import { AccountPageShell } from "@mobile/components/AccountPageShell";
import {
  GoGoPassPaywall,
  isGoGoPassPaywallSupported,
} from "@mobile/billing/GoGoPassPaywall";
import { useGoGoPassPurchase } from "@mobile/billing/useGoGoPassPurchase";
import { isGoGoPassEnabled } from "@mobile/config/featureFlags";
import { useCopy } from "@mobile/i18n/useCopy";
import { haptics } from "@mobile/lib/haptics";
import {
  mobileShellLayout,
  webMembershipLanding,
} from "@mobile/design/webDesignParity";
import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import { premiumPanelCardStyle } from "@mobile/theme/premiumPanelCard";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { radii, shadows, spacing, typography } from "@mobile/theme/tokens";
import { sectionHeaderStyle } from "@mobile/theme/sectionHeader";

// #1867: fallback copy only. When billing.status.benefits is present the hero
// and perk cards render the numbers the API actually grants (see
// buildBenefitCopy) — these literals cover the DTO omitting `benefits` (status
// still loading, or an older API). Fallback is the long-standing published
// copy, never invented numbers.
const memberBenefits = [
  "Up to ฿20 off two withdrawals each membership month",
  "20% boost for GoGoQuest",
  "20% boost for My Rating Score",
] as const;

const faqItems = [
  {
    answer:
      "All membership charges are in Thai Baht (THB). The price you see is the price you pay.",
    question: "What currency am I charged in?",
  },
  {
    answer:
      "Use Manage subscription whenever you like. You keep access until the end of the paid period.",
    question: "Can I cancel anytime?",
  },
  {
    answer:
      "Membership benefits start after checkout completes and follow the in-app eligibility rules.",
    question: "When do member benefits start?",
  },
  {
    answer:
      "No. Deleting your GoGoCash account does not cancel App Store, Google Play, or web subscription billing. Manage or cancel the subscription first.",
    question: "Does account deletion cancel my subscription?",
  },
] as const;

// Web parity: the pricing trust strip under the CTA. Byte-exact copies of the
// membership.trust* values in packages/i18n/messages/en.json (#1867) — the
// earlier shorthand ("Billed in THB") matched no catalog entry, so tc() fell
// back to English for Thai members. The Thai for these already ships in
// th.json; this is a reuse, not new copy.
const MEMBERSHIP_TRUST = [
  "All charges are in Thai Baht (THB).",
  "Cancel anytime from your account — no lock-in.",
  "If you cancel, you keep full access until the end of your paid period.",
] as const;

type GoGoPassBenefits = NonNullable<
  GoGoPassSubscriptionStatusResponse["benefits"]
>;

/**
 * #1867: benefit copy renders the numbers the API actually grants
 * (billing.status.benefits) instead of literals that drift from config.
 *
 * tc() is an exact-string reverse lookup, so a template literal with the number
 * already baked in can never match a catalog entry. Translate the placeholder
 * templates first, then interpolate — the compose pattern the profile screen
 * already uses for "Invited : {count}". Until the template keys land in the
 * mobile overlay, tc() falls back to the input English, which still
 * interpolates correctly.
 */
function buildBenefitCopy(
  tc: (english: string) => string,
  benefits: GoGoPassBenefits | undefined,
) {
  if (!benefits) {
    return {
      boostPerkBody: "GoGoQuest and My Rating Score earn a 20% lift.",
      heroBenefits: memberBenefits.map((benefit) => tc(benefit)),
      withdrawPerkBody: "Up to ฿20 off two withdrawals each membership month.",
    };
  }
  const cap = String(benefits.withdrawFeeWaiverCapThb);
  const count = String(benefits.withdrawFeeWaiversPerMonth);
  const quest = String(benefits.questBoostPercent);
  const rating = String(benefits.ratingBoostPercent);
  return {
    // One shared number is only accurate while the boosts actually match;
    // when config splits them, each product names its own lift.
    boostPerkBody:
      benefits.questBoostPercent === benefits.ratingBoostPercent
        ? tc("GoGoQuest and My Rating Score earn a {percent}% lift.").replace(
            "{percent}",
            quest,
          )
        : tc(
            "GoGoQuest earns a {quest}% lift and My Rating Score a {rating}% lift.",
          )
            .replace("{quest}", quest)
            .replace("{rating}", rating),
    heroBenefits: [
      tc("Up to ฿{cap} off {count} withdrawals each membership month")
        .replace("{cap}", cap)
        .replace("{count}", count),
      tc("{percent}% boost for GoGoQuest").replace("{percent}", quest),
      tc("{percent}% boost for My Rating Score").replace("{percent}", rating),
    ],
    // Separate template (not the hero line + "."): Thai does not close
    // sentences with a period, so punctuation belongs inside the catalog value.
    withdrawPerkBody: tc(
      "Up to ฿{cap} off {count} withdrawals each membership month.",
    )
      .replace("{cap}", cap)
      .replace("{count}", count),
  };
}

export function CustomerMembershipScreen() {
  const styles = useThemedStyles(createMembershipScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  const { width } = useWindowDimensions();
  const isDesktop = width >= mobileShellLayout.desktopBreakpoint;
  const [billingAnnual, setBillingAnnual] = useState(true);
  const [managementError, setManagementError] = useState(false);
  const [openFaq, setOpenFaq] = useState(0);
  const billing = useGoGoPassPurchase();
  // #1867: benefit numbers come from the server's GoGoPass config when present.
  const { boostPerkBody, heroBenefits, withdrawPerkBody } = buildBenefitCopy(
    tc,
    billing.status?.benefits,
  );
  const membershipActive = billing.status?.isActive === true;
  const benefitsReady =
    membershipActive && billing.status?.benefits?.active === true;
  const purchaseBusy = billing.phase === "purchasing";
  const restoreBusy = billing.phase === "restoring";
  // #1665: the RevenueCat paywall replaces the hand-rolled plan picker only
  // once the SDK is configured for display. Until then (and always on web,
  // where the UI package has no implementation) the custom checkout stays.
  const showEmbeddedPaywall =
    isGoGoPassPaywallSupported && billing.paywallReady && billing.canPurchase;
  const canPreparePaywall =
    isGoGoPassPaywallSupported && billing.canPurchase && !billing.paywallReady;
  const { preparePaywall } = billing;
  useEffect(() => {
    if (canPreparePaywall) void preparePaywall();
  }, [canPreparePaywall, preparePaywall]);

  // GoGoPass rollout flag: when hidden this landing is unreachable — bounce to
  // the profile hub. The guard sits BELOW the hooks so the hook order stays
  // unconditional (the flag is a build-time constant, but rules-of-hooks first).
  if (!isGoGoPassEnabled()) {
    return <Redirect href="/profile" />;
  }

  return (
    <AccountPageShell
      activeRouteId="profile"
      showTitle={false}
      title={tc("GoGoPass")}
    >
      <View style={styles.membershipStack}>
        {/* Mobile-only back link — on desktop the persistent sidebar handles navigation
              (web parity: the SubPage topbar is md:hidden). */}
        {isDesktop ? null : (
          <Link asChild href="/profile">
            <Pressable accessibilityRole="link" style={styles.backLink}>
              <ChevronLeftIcon
                color={colors.accent}
                size={26}
                strokeWidth={typography.iconStrokeWidth}
              />
              <Text style={styles.backLinkText}>GoGoPass</Text>
            </Pressable>
          </Link>
        )}

        <View style={styles.hero}>
          <Text style={styles.kicker}>{tc("Membership offer")}</Text>
          <Text style={styles.title}>
            {tc("Go premium for less than a coffee a week.")}
          </Text>
          <Text style={styles.body}>
            {tc("Unlock GoGoPass for ฿49/month or ฿490/year:")}
          </Text>
          <View style={styles.benefitList}>
            {/* Already composed (translated + numbers interpolated) — no tc here. */}
            {heroBenefits.map((benefit) => (
              <View key={benefit} style={styles.benefitRow}>
                <CheckIcon
                  color={colors.primaryDark}
                  size={18}
                  strokeWidth={2.2}
                />
                <Text numberOfLines={2} style={styles.benefitText}>
                  {benefit}
                </Text>
              </View>
            ))}
          </View>
        </View>

        <View style={styles.billingSection}>
          <Text style={styles.sectionTitle}>{tc("Choose your billing")}</Text>
          <Text style={styles.sectionBody}>
            {tc(
              "Same membership - pick monthly flexibility or annual savings.",
            )}
          </Text>
          {showEmbeddedPaywall ? (
            <GoGoPassPaywall
              // The close control on the RevenueCat template calls whatever we
              // pass here. Passing nothing made it a no-op, so a member who
              // opened the paywall had no in-app way out. Deep links can land
              // here with no history, hence the /profile fallback — the same
              // destination as the mobile back link above.
              onDismiss={() => {
                if (router.canGoBack()) {
                  router.back();
                  return;
                }
                router.replace("/profile");
              }}
              performPurchase={async (period) => {
                const outcome = await billing.purchaseWithOutcome(period);
                if (outcome === "active" || outcome === "already_active") {
                  await haptics.success();
                }
                return outcome;
              }}
              performRestore={async () => {
                const restored = await billing.restore();
                if (restored) await haptics.success();
                return restored;
              }}
              style={styles.embeddedPaywall}
            />
          ) : (
          <View
            accessibilityLabel={tc("Billing period")}
            style={styles.toggleRow}
          >
            <Pressable
              accessibilityState={{ selected: !billingAnnual }}
              onPress={() => {
                // Medium-impact haptic on billing-cycle selection (fire-and-forget; web no-op).
                void haptics.impact();
                setBillingAnnual(false);
              }}
              style={[
                styles.billingChoice,
                !billingAnnual ? styles.billingChoiceActive : null,
              ]}
            >
              <Text numberOfLines={1} style={styles.billingLabel}>
                {tc("Monthly")}
              </Text>
              <Text style={styles.billingAmount}>฿49/mo</Text>
              <Text numberOfLines={2} style={styles.billingHint}>
                {tc("Billed monthly - cancel anytime")}
              </Text>
            </Pressable>
            <Pressable
              accessibilityState={{ selected: billingAnnual }}
              onPress={() => {
                // Medium-impact haptic on billing-cycle selection (fire-and-forget; web no-op).
                void haptics.impact();
                setBillingAnnual(true);
              }}
              style={[
                styles.billingChoice,
                billingAnnual ? styles.billingChoiceActive : null,
              ]}
            >
              <Text style={styles.bestValue}>{tc("Best value")}</Text>
              <Text numberOfLines={1} style={styles.billingLabel}>
                {tc("Annual")}
              </Text>
              <Text style={styles.billingAmount}>฿490/yr</Text>
              <Text numberOfLines={2} style={styles.billingHint}>
                {tc("~฿41/mo effective when billed yearly")}
              </Text>
            </Pressable>
            {/*
              #1867: annual starts pre-selected (billingAnnual defaults true).
              A default on a money surface needs a disclosure, not a silent
              nudge. membership.billingAnnualNudge already ships in both
              locales — byte-exact reuse.
            */}
            <Text style={styles.annualNudgeText}>
              {tc(
                "Annual is pre-selected — lowest effective monthly price with the same full membership.",
              )}
            </Text>
          </View>
          )}
          {membershipActive ? (
            <View style={styles.activeNotice}>
              <CheckIcon
                color={colors.primaryDark}
                size={18}
                strokeWidth={2.4}
              />
              <View style={styles.noticeCopy}>
                <Text style={styles.activeTitle}>
                  {tc("GoGoPass is active")}
                </Text>
                <Text style={styles.activeBody}>
                  {tc(
                    benefitsReady
                      ? "Your GoGoPass benefits are ready."
                      : "Benefits are paused while we verify your membership. No new benefit will be spent until verification succeeds.",
                  )}
                </Text>
              </View>
            </View>
          ) : billing.unavailableReason === "operation_in_progress" ? (
            <View style={styles.disabledNotice}>
              <SparklesIcon
                color={colors.primaryDark}
                size={18}
                strokeWidth={2}
              />
              <Text style={styles.disabledText}>
                {tc("Finishing your current membership action…")}
              </Text>
            </View>
          ) : billing.unavailableReason === "pilot_closed" ? (
            <View style={styles.disabledNotice}>
              <SparklesIcon
                color={colors.primaryDark}
                size={18}
                strokeWidth={2}
              />
              <Text style={styles.disabledText}>
                {tc("Pilot enrollment is currently full.")}
              </Text>
            </View>
          ) : billing.unavailableReason &&
            billing.unavailableReason !== "status_loading" ? (
            <View style={styles.disabledNotice}>
              <SparklesIcon
                color={colors.primaryDark}
                size={18}
                strokeWidth={2}
              />
              <Text style={styles.disabledText}>
                {tc(
                  "Online checkout isn't available right now. Please try again later.",
                )}
              </Text>
            </View>
          ) : billing.unavailableReason === "status_loading" ? (
            <View style={styles.disabledNotice}>
              <SparklesIcon
                color={colors.primaryDark}
                size={18}
                strokeWidth={2}
              />
              <Text style={styles.disabledText}>
                {tc("Checking your GoGoPass status…")}
              </Text>
            </View>
          ) : null}
          {membershipActive && billing.status?.managementUrl ? (
            <Pressable
              accessibilityRole="link"
              onPress={() => {
                void (async () => {
                  setManagementError(false);
                  try {
                    await Linking.openURL(billing.status!.managementUrl!);
                  } catch {
                    setManagementError(true);
                  }
                })();
              }}
              style={styles.restoreAction}
            >
              <Text style={styles.restoreActionText}>
                {tc("Manage subscription")}
              </Text>
            </Pressable>
          ) : null}
          {managementError ? (
            <Text style={styles.errorText}>
              {tc("Could not open subscription management. Please try again.")}
            </Text>
          ) : null}
          {billing.errorCode === "purchase_cancelled" ? (
            <Text style={styles.errorText}>
              {tc(
                "Purchase was cancelled. You can reopen checkout using the same reserved pilot seat.",
              )}
            </Text>
          ) : billing.errorCode === "entitlement_pending" ? (
            <Text style={styles.errorText}>
              {tc(
                "The store may have completed your purchase. Membership confirmation is still pending. Check membership status before trying again.",
              )}
            </Text>
          ) : billing.errorCode === "purchase_failed" ? (
            <Text style={styles.errorText}>
              {tc(
                "We couldn't confirm whether the store completed this purchase. Check membership status before trying again.",
              )}
            </Text>
          ) : billing.errorCode === "status_error" ? (
            <Text style={styles.errorText}>
              {tc(
                "We couldn't check your GoGoPass status. Check again when your connection is available.",
              )}
            </Text>
          ) : billing.errorCode ? (
            <Text style={styles.errorText}>
              {tc("Could not start GoGoPass checkout. Please try again.")}
            </Text>
          ) : null}
          {billing.phase === "error" ||
          billing.unavailableReason === "operation_in_progress" ||
          (membershipActive && !benefitsReady) ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                void billing.reconcile();
              }}
              style={styles.restoreAction}
            >
              <Text style={styles.restoreActionText}>
                {tc("Check membership status")}
              </Text>
            </Pressable>
          ) : null}
          {billing.canPurchase && !showEmbeddedPaywall ? (
            <Pressable
              accessibilityLabel={tc(
                billingAnnual ? "Get ฿490/year" : "Start for ฿49/month",
              )}
              accessibilityRole="button"
              accessibilityState={{
                busy: purchaseBusy,
                disabled: purchaseBusy,
              }}
              disabled={purchaseBusy}
              onPress={() => {
                void (async () => {
                  const activated = await billing.purchase(
                    billingAnnual ? "annual" : "monthly",
                  );
                  if (activated) await haptics.success();
                })();
              }}
              style={styles.primaryAction}
            >
              <Text numberOfLines={1} style={styles.primaryActionText}>
                {tc(
                  purchaseBusy
                    ? "Starting secure checkout…"
                    : billingAnnual
                      ? "Get ฿490/year"
                      : "Start for ฿49/month",
                )}
              </Text>
            </Pressable>
          ) : null}
          {billing.supportsRestore && !membershipActive ? (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ busy: restoreBusy, disabled: restoreBusy }}
              disabled={restoreBusy}
              onPress={() => {
                void (async () => {
                  const restored = await billing.restore();
                  if (restored) await haptics.success();
                })();
              }}
              style={styles.restoreAction}
            >
              <Text style={styles.restoreActionText}>
                {tc(restoreBusy ? "Restoring…" : "Restore purchases")}
              </Text>
            </Pressable>
          ) : null}
          <View style={styles.trustStrip}>
            {MEMBERSHIP_TRUST.map((item) => (
              <View key={item} style={styles.trustItem}>
                <CheckIcon
                  color={colors.primaryDark}
                  size={14}
                  strokeWidth={2.4}
                />
                <Text style={styles.trustText}>{tc(item)}</Text>
              </View>
            ))}
          </View>
        </View>

        {/* Desktop: the three perks sit side by side as equal columns; mobile stays stacked. */}
        <View
          style={[styles.perksGrid, isDesktop ? styles.perksGridDesktop : null]}
        >
          {/*
            #1867: the first two bodies are composed from billing.status.benefits
            (already translated + interpolated upstream; PerkCard's inner tc is a
            safe no-op on a composed string — the reverse lookup is keyed on
            English catalog values).
          */}
          <PerkCard
            desktop={isDesktop}
            icon="wallet"
            title="Withdrawal fee discounts"
            body={withdrawPerkBody}
          />
          <PerkCard
            desktop={isDesktop}
            icon="sparkles"
            title="Reward boosts"
            body={boostPerkBody}
          />
          <PerkCard
            desktop={isDesktop}
            icon="pass"
            title="One pass, every platform"
            body="Use the same GoGoCash account on iOS, Android, and web."
          />
        </View>

        <View style={styles.savingsSection}>
          <Text style={styles.sectionTitle}>
            {tc(webMembershipLanding.savings.heading)}
          </Text>
          <Text style={styles.sectionBody}>
            {tc(webMembershipLanding.savings.subtitle)}
          </Text>
          <View style={styles.savingsCard}>
            <View style={styles.savingsRow}>
              <Text style={styles.savingsRowLabel}>
                {tc(webMembershipLanding.savings.monthlyLine)}
              </Text>
              <Text style={styles.savingsRowValue}>
                {webMembershipLanding.savings.monthlyValue}
              </Text>
            </View>
            <View style={styles.savingsRow}>
              <Text style={styles.savingsRowLabel}>
                {tc(webMembershipLanding.savings.annualLine)}
              </Text>
              <Text style={styles.savingsRowValue}>
                {webMembershipLanding.savings.annualValue}
              </Text>
            </View>
            <View style={[styles.savingsRow, styles.savingsRowTotal]}>
              <Text style={styles.savingsRowLabel}>
                {tc(webMembershipLanding.savings.youSaveLabel)}
              </Text>
              <Text style={styles.savingsRowAccent}>
                {webMembershipLanding.savings.youSaveValue}
              </Text>
            </View>
            <Text style={styles.savingsFootnote}>
              {tc(webMembershipLanding.savings.footnote)}
            </Text>
          </View>
        </View>

        <View style={styles.socialSection}>
          <Text style={styles.sectionTitle}>
            {tc(webMembershipLanding.socialProof.heading)}
          </Text>
          <Text style={styles.sectionBody}>
            {tc(webMembershipLanding.socialProof.subtitle)}
          </Text>
          <View style={styles.statsRow}>
            {webMembershipLanding.socialProof.stats.map((stat) => (
              <View key={stat.caption} style={styles.statCard}>
                <Text style={styles.statValue}>{stat.value}</Text>
                <Text style={styles.statCaption}>{tc(stat.caption)}</Text>
              </View>
            ))}
          </View>
        </View>

        <View style={styles.faqSection}>
          <Text style={styles.sectionTitle}>
            {tc("Billing & membership FAQ")}
          </Text>
          {faqItems.map((item, index) => {
            const open = index === openFaq;
            return (
              <View key={item.question} style={styles.faqItem}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ expanded: open }}
                  onPress={() => setOpenFaq(open ? -1 : index)}
                  style={styles.faqQuestionRow}
                >
                  <Text numberOfLines={2} style={styles.faqQuestion}>
                    {tc(item.question)}
                  </Text>
                  <View style={open ? styles.faqIconOpen : null}>
                    <PlusIcon
                      color={colors.primaryDark}
                      size={20}
                      strokeWidth={2.2}
                    />
                  </View>
                </Pressable>
                {open ? (
                  <Text numberOfLines={4} style={styles.faqAnswer}>
                    {tc(item.answer)}
                  </Text>
                ) : null}
              </View>
            );
          })}
        </View>
      </View>
    </AccountPageShell>
  );
}

function PerkCard({
  body,
  desktop = false,
  icon,
  title,
}: {
  body: string;
  desktop?: boolean;
  icon: "pass" | "sparkles" | "wallet";
  title: string;
}) {
  const styles = useThemedStyles(createMembershipScreenStyles);
  const { colors } = useTheme();
  const Icon =
    icon === "wallet" ? WalletIcon : icon === "pass" ? CheckIcon : SparklesIcon;
  const tc = useCopy();

  return (
    <View style={[styles.perkCard, desktop ? styles.perkCardDesktop : null]}>
      <View style={styles.perkIcon}>
        <Icon
          color={colors.primaryDark}
          size={22}
          strokeWidth={typography.iconStrokeWidth}
        />
      </View>
      <Text numberOfLines={2} style={styles.perkTitle}>
        {tc(title)}
      </Text>
      <Text numberOfLines={3} style={styles.perkBody}>
        {tc(body)}
      </Text>
    </View>
  );
}

function createMembershipScreenStyles(colors: ThemeColors) {
  return StyleSheet.create({
    membershipStack: {
      gap: spacing.homeStackGap,
      width: "100%",
    },
    backLink: {
      alignItems: "center",
      flexDirection: "row",
      gap: spacing.sm,
      minHeight: 44,
    },
    backLinkText: {
      color: colors.accent,
      fontFamily: typography.family,
      fontSize: 24,
      fontWeight: "800",
    },
    hero: premiumPanelCardStyle(colors, {
      gap: spacing.md,
      padding: spacing.lg,
    }),
    kicker: {
      color: colors.primaryDark,
      fontFamily: typography.family,
      fontSize: typography.caption,
      fontWeight: "700",
      letterSpacing: 0.4,
      textTransform: "uppercase",
    },
    title: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: typography.sectionTitle,
      fontWeight: "700",
      lineHeight: 34,
    },
    body: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.body,
      lineHeight: typography.bodyLineHeight,
    },
    benefitList: {
      gap: spacing.sm,
    },
    benefitRow: {
      alignItems: "center",
      flexDirection: "row",
      gap: spacing.sm,
    },
    benefitText: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: typography.body,
      fontWeight: "700",
    },
    billingSection: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: radii.lg,
      borderWidth: 1,
      boxShadow: shadows.cardCss,
      gap: spacing.md,
      padding: spacing.lg,
    },
    sectionTitle: sectionHeaderStyle(colors),
    sectionBody: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.body,
      lineHeight: 22,
    },
    toggleRow: {
      gap: spacing.md,
    },
    // Native-only surface: the RevenueCat paywall draws its own plan cards and
    // needs bounded height inside the shell scroll view.
    embeddedPaywall: {
      borderRadius: radii.md,
      minHeight: 560,
      overflow: "hidden",
    },
    billingChoice: {
      backgroundColor: pickThemed(colors, "#F7FAF8", colors.fieldMuted),
      borderColor: colors.border,
      borderRadius: radii.md,
      borderWidth: 1,
      gap: spacing.xs,
      padding: spacing.md,
    },
    billingChoiceActive: {
      backgroundColor: pickThemed(colors, "#EAFBF6", colors.primarySoft),
      borderColor: colors.primary,
    },
    bestValue: {
      alignSelf: "flex-start",
      backgroundColor: colors.primary,
      borderRadius: radii.chip,
      color: colors.white,
      fontFamily: typography.family,
      fontSize: 11,
      fontWeight: "700",
      paddingHorizontal: spacing.sm,
      paddingVertical: 3,
    },
    billingLabel: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: typography.body,
      fontWeight: "700",
    },
    billingAmount: {
      color: colors.primaryDark,
      fontFamily: typography.family,
      fontSize: 26,
      fontWeight: "700",
    },
    billingHint: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.caption,
    },
    // #1867: annual pre-selection disclosure under the plan cards.
    annualNudgeText: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.caption,
      lineHeight: 18,
    },
    disabledNotice: {
      alignItems: "center",
      backgroundColor: pickThemed(colors, "#F3FBF8", colors.fieldMuted),
      borderColor: colors.border,
      borderRadius: radii.md,
      borderWidth: 1,
      flexDirection: "row",
      gap: spacing.sm,
      padding: spacing.md,
    },
    disabledText: {
      color: pickThemed(colors, colors.accent, colors.ink),
      flex: 1,
      fontFamily: typography.family,
      fontSize: typography.caption,
      fontWeight: "800",
    },
    activeNotice: {
      alignItems: "center",
      backgroundColor: colors.primarySoft,
      borderColor: colors.primary,
      borderRadius: radii.md,
      borderWidth: 1,
      flexDirection: "row",
      gap: spacing.sm,
      padding: spacing.md,
    },
    noticeCopy: {
      flex: 1,
      gap: 2,
    },
    activeTitle: {
      color: colors.primaryDark,
      fontFamily: typography.family,
      fontSize: typography.body,
      fontWeight: "800",
    },
    activeBody: {
      color: colors.accentSoft,
      fontFamily: typography.family,
      fontSize: typography.caption,
    },
    errorText: {
      color: colors.danger,
      fontFamily: typography.family,
      fontSize: typography.caption,
      lineHeight: 18,
    },
    primaryAction: {
      alignItems: "center",
      backgroundColor: colors.primaryDark,
      borderRadius: radii.chip,
      justifyContent: "center",
      minHeight: 50,
    },
    primaryActionText: {
      color: colors.onPrimaryDark,
      fontFamily: typography.family,
      fontSize: typography.body,
      fontWeight: "700",
    },
    restoreAction: {
      alignItems: "center",
      borderColor: colors.primary,
      borderRadius: radii.chip,
      borderWidth: 1,
      justifyContent: "center",
      minHeight: 44,
      paddingHorizontal: spacing.md,
    },
    restoreActionText: {
      color: colors.primaryDark,
      fontFamily: typography.family,
      fontSize: typography.caption,
      fontWeight: "700",
    },
    trustStrip: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: spacing.md,
      justifyContent: "center",
      marginTop: spacing.xs,
    },
    trustItem: {
      alignItems: "center",
      flexDirection: "row",
      gap: 5,
    },
    trustText: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.caption,
    },
    perksGrid: {
      gap: spacing.md,
    },
    perksGridDesktop: {
      alignItems: "stretch",
      flexDirection: "row",
    },
    perkCardDesktop: {
      flexBasis: 0,
      flexGrow: 1,
      minWidth: 0,
    },
    perkCard: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: radii.md,
      borderWidth: 1,
      gap: spacing.sm,
      padding: spacing.md,
    },
    perkIcon: {
      alignItems: "center",
      backgroundColor: colors.primarySoft,
      borderRadius: radii.sm,
      height: 42,
      justifyContent: "center",
      width: 42,
    },
    perkTitle: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: typography.body,
      fontWeight: "700",
    },
    perkBody: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.caption,
      lineHeight: 18,
    },
    faqSection: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: radii.lg,
      borderWidth: 1,
      gap: spacing.sm,
      padding: spacing.lg,
    },
    faqItem: {
      borderTopColor: colors.border,
      borderTopWidth: 1,
      gap: spacing.xs,
      paddingTop: spacing.md,
    },
    faqQuestionRow: {
      alignItems: "center",
      flexDirection: "row",
      gap: spacing.sm,
      justifyContent: "space-between",
    },
    faqIconOpen: {
      transform: [{ rotate: "45deg" }],
    },
    faqQuestion: {
      color: colors.ink,
      flex: 1,
      fontFamily: typography.family,
      fontSize: typography.body,
      fontWeight: "800",
    },
    faqAnswer: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.caption,
      lineHeight: 19,
    },
    savingsSection: {
      gap: spacing.md,
    },
    savingsCard: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: radii.lg,
      borderWidth: 1,
      boxShadow: shadows.cardCss,
      gap: spacing.sm,
      padding: spacing.lg,
    },
    savingsRow: {
      alignItems: "center",
      flexDirection: "row",
      justifyContent: "space-between",
    },
    savingsRowTotal: {
      borderTopColor: colors.border,
      borderTopWidth: 1,
      marginTop: spacing.xs,
      paddingTop: spacing.sm,
    },
    savingsRowLabel: {
      color: colors.ink,
      flex: 1,
      fontFamily: typography.family,
      fontSize: typography.body,
    },
    savingsRowValue: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: typography.body,
      fontWeight: "700",
    },
    savingsRowAccent: {
      color: colors.primaryDark,
      fontFamily: typography.family,
      fontSize: typography.title,
      fontWeight: "800",
    },
    savingsFootnote: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.caption,
      lineHeight: 18,
      marginTop: spacing.xs,
    },
    socialSection: {
      gap: spacing.md,
    },
    statsRow: {
      flexDirection: "row",
      gap: spacing.sm,
    },
    statCard: {
      alignItems: "center",
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: radii.md,
      borderWidth: 1,
      flex: 1,
      gap: spacing.xs,
      padding: spacing.md,
    },
    statValue: {
      color: colors.primaryDark,
      fontFamily: typography.family,
      fontSize: 24,
      fontWeight: "800",
    },
    statCaption: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.caption,
      lineHeight: 16,
      textAlign: "center",
    },
  });
}
