import { Link, Redirect } from "expo-router";
import {
  CheckCircle as CheckCircleIcon,
  ChevronLeft as ChevronLeftIcon,
  Lock as LockIcon,
  Star as StarIcon,
} from "@mobile/theme/icons";
import type { ReactNode } from "react";
import { createContext, useContext } from "react";
import type { DimensionValue, ViewStyle } from "react-native";
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";

import { AccountPageShell } from "@mobile/components/AccountPageShell";
import { isCreditScoreEnabled } from "@mobile/config/featureFlags";
import { useCopy } from "@mobile/i18n/useCopy";
import { haptics } from "@mobile/lib/haptics";
import { mobileShellLayout, webCreditScorePage } from "@mobile/design/webDesignParity";
import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { radii, shadows, spacing, typography } from "@mobile/theme/tokens";
import { useUserRating } from "@mobile/rating/useUserRating";
import type { RatingRowHref, RatingViewModel } from "@mobile/rating/mapRatingToViewModel";
import {
  RATING_ROW_POINTS_TEMPLATE,
  RATING_TIER_RANGE_TEMPLATE,
  fillPointsAndTier,
  fillProgressLabel,
  fillRowPoints,
  fillRowSubLabel,
  fillTier,
} from "@mobile/rating/ratingCopy";


const RatingViewContext = createContext<RatingViewModel | null>(null);

function useRatingView(): RatingViewModel {
  const value = useContext(RatingViewContext);
  if (!value) {
    throw new Error("useRatingView requires RatingViewContext");
  }
  return value;
}

export function CustomerCreditScoreScreen() {
  const styles = useThemedStyles(createCreditScoreScreenStyles);
  const { width } = useWindowDimensions();
  const isDesktop = width >= mobileShellLayout.desktopBreakpoint;
  const { viewModel, status, retry } = useUserRating();

  // Direct-URL guard for the rollout flag (mirrors CustomerGoGoTrackScreen /
  // CustomerMembershipScreen). The flag is default-ON and this screen has
  // shipped (#959 Phase 4) — only the literal "0" hides it.
  if (!isCreditScoreEnabled()) {
    return <Redirect href="/profile" />;
  }

  return (
    <RatingViewContext.Provider value={viewModel}>
      <CreditScoreSubPage>
        {/* Mobile-only back link — on desktop the persistent sidebar handles navigation
            (web parity: the SubPage topbar is md:hidden). */}
        {isDesktop ? null : <CreditScoreTopBar />}
        {/* Web parity: the page is a centered column capped at max-w-2xl (672px) on desktop. */}
        <View style={[styles.content, isDesktop ? styles.contentDesktop : null]}>
          {/*
            `viewModel` falls back to the webCreditScorePage design-parity DEMO
            (score 160, Bronze, "Email verified"/"Phone verified") whenever the
            request has no data — see mapRatingToViewModel. Rendering the cards
            while loading or after an error therefore shows a stranger's score
            and unearned verification ticks as the member's own. Branch before
            the cards so demo data can only reach the screen in `idle`, which IS
            the intended demo mode (no session / non-backend account source).
          */}
          {status === "loading" ? (
            <CreditScoreLoadingState />
          ) : status === "error" ? (
            <CreditScoreErrorState onRetry={retry} />
          ) : (
            <>
              <CreditScoreHero />
              <CreditScoreProgressCard />
              <CreditScoreTierLadder />
              <CreditScoreBreakdown />
              <CreditScoreBenefits />
              <CreditScoreBoostCard />
            </>
          )}
        </View>
      </CreditScoreSubPage>
    </RatingViewContext.Provider>
  );
}

function CreditScoreLoadingState() {
  const styles = useThemedStyles(createCreditScoreScreenStyles);
  const tc = useCopy();
  // Both a11y props on purpose, not a duplicate: accessibilityRole="progressbar"
  // is what VoiceOver/TalkBack read on native, and role="status" is the ARIA
  // live region react-native-web emits for the web build.
  return (
    <View accessibilityRole="progressbar" role="status" style={styles.stateBlock}>
      <Text style={styles.stateTitle}>{tc("Loading your rating score…")}</Text>
    </View>
  );
}

function CreditScoreErrorState({ onRetry }: { onRetry: () => void }) {
  const styles = useThemedStyles(createCreditScoreScreenStyles);
  const tc = useCopy();
  return (
    <View role="alert" style={styles.stateBlock}>
      <Text style={styles.stateTitle}>{tc("We could not load your rating score")}</Text>
      <Text style={styles.stateBody}>
        {tc("Your points are safe — this was a connection problem, not a change to your score.")}
      </Text>
      <Pressable
        onPress={() => {
          haptics.impact();
          onRetry();
        }}
        role="button"
        style={styles.stateButton}
      >
        <Text style={styles.stateButtonText}>{tc("Try again")}</Text>
      </Pressable>
    </View>
  );
}

function CreditScoreSubPage({ children }: { children: ReactNode }) {
  const styles = useThemedStyles(createCreditScoreScreenStyles);
  const tc = useCopy();
  return (
    <AccountPageShell activeRouteId="profile" showTitle={false} title={tc(webCreditScorePage.title)}>
      <View style={[styles.surface, styles.creditScoreSurfaceSpacing]}>{children}</View>
    </AccountPageShell>
  );
}

function CreditScoreTopBar() {
  const styles = useThemedStyles(createCreditScoreScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  return (
    <Link asChild href="/profile">
      <Pressable accessibilityRole="link" style={styles.topBar}>
        <ChevronLeftIcon color={colors.accent} size={26} strokeWidth={typography.iconStrokeWidth} />
        <Text style={styles.topBarTitle}>{tc(webCreditScorePage.title)}</Text>
      </Pressable>
    </Link>
  );
}

function CreditScoreHero() {
  const styles = useThemedStyles(createCreditScoreScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  const rating = useRatingView();
  const heroProgress = `${rating.heroProgressPercent}%` as DimensionValue;

  return (
    <View style={styles.heroCard}>
      <View style={styles.cardTopStrip} />
      <Text style={styles.heroLabel}>{tc(webCreditScorePage.heroLabel)}</Text>
      <View style={styles.scoreStack}>
        {/*
          #1426 — was the ⭐ emoji, which rendered in the system font and read as
          "assembled from a different app". `colors.primaryDark` (not
          `colors.primary`) is the brand green that actually flips per theme:
          primary is #00CC99 in BOTH palettes and computes to ~2:1 on the white
          card, i.e. invisible in light mode.
        */}
        <StarIcon
          color={colors.primaryDark}
          size={44}
          strokeWidth={typography.iconStrokeWidth}
          weight="fill"
        />
        <Text style={styles.scoreValue}>{rating.score}</Text>
      </View>
      <ProgressTrack progress={heroProgress} slim />
      <Text numberOfLines={1} style={styles.tierLabel}>
        {tc(rating.tier)}
      </Text>
      {/*
        Translate the template, THEN fill it. The reverse-lookup translator keys
        on the whole English sentence, so interpolating first guarantees English.
        `tier` falls back to the current tier because the at-top-tier variant
        names where the member already is, not where they are going.
      */}
      <Text numberOfLines={2} style={styles.mutedCenter}>
        {fillPointsAndTier(tc(rating.pointsToNextTier), {
          points: rating.pointsToNext,
          tier: rating.nextTier ?? rating.tier,
        })}
      </Text>
    </View>
  );
}

/**
 * The tier reference + running total. Deliberately has NO progress bar and does
 * NOT restate the points-to-next-tier delta.
 *
 * #1426 — this card used to render a second `ProgressTrack` off the same
 * `heroProgressPercent` as the hero, plus a second copy of
 * `rating.pointsToNextTier`: "Two bars, one meaning." The delta is now stated
 * once, in the hero. This card answers a different question — where the tiers
 * go, and how far along the 1000-point scale the member is.
 */
function CreditScoreProgressCard() {
  const styles = useThemedStyles(createCreditScoreScreenStyles);
  const tc = useCopy();
  const rating = useRatingView();
  return (
    <View style={styles.progressCard}>
      <Text style={styles.progressTitle}>{tc(rating.progressTitle)}</Text>
      {/*
        Previously rendered bare, with no tc() at all, so the English word "pts"
        showed in Thai unconditionally. `{max}` is filled rather than hardcoded
        because max_score is admin-configurable.
      */}
      <Text style={styles.progressLabel}>
        {fillProgressLabel(tc(rating.progressLabel), {
          current: rating.score,
          max: rating.maxScore,
        })}
      </Text>
    </View>
  );
}

/**
 * The tier ladder — #1426's "section 2: the destinations".
 *
 * Renders only when the API actually sent a ladder. An older API omits `tiers`,
 * and an empty section is better than inventing rungs. Deliberately carries NO
 * progress bar: the hero already states where the member is, and repeating it here
 * is the duplication this ticket was filed about.
 */
function CreditScoreTierLadder() {
  const styles = useThemedStyles(createCreditScoreScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  const rating = useRatingView();

  if (rating.tiers.length === 0) return null;

  return (
    <View style={styles.ladderSection}>
      <Text style={styles.breakdownTitle}>{tc("Tiers")}</Text>
      <View style={styles.rowStack}>
        {rating.tiers.map((tier) => {
          const isCurrent = tier.name === rating.tier;
          return (
            <View
              key={tier.name}
              style={[styles.ladderRow, isCurrent ? styles.ladderRowCurrent : null]}
            >
              {/* The tier's own colour, straight from the admin config. */}
              <View style={[styles.ladderDot, { backgroundColor: tier.color }]} />
              <Text numberOfLines={1} style={styles.ladderName}>
                {tc(tier.name)}
              </Text>
              <Text numberOfLines={1} style={styles.ladderRange}>
                {fillProgressLabel(tc(RATING_TIER_RANGE_TEMPLATE), {
                  current: tier.min_score,
                  max: tier.max_score,
                })}
              </Text>
              {isCurrent ? (
                <CheckCircleIcon
                  color={colors.primaryDark}
                  size={18}
                  strokeWidth={typography.iconStrokeWidth}
                  weight="fill"
                />
              ) : null}
            </View>
          );
        })}
      </View>
    </View>
  );
}

function ProgressTrack({ progress, slim = false }: { progress: DimensionValue; slim?: boolean }) {
  const styles = useThemedStyles(createCreditScoreScreenStyles);
  return (
    <View style={[styles.progressTrack, slim ? styles.progressTrackSlim : null]}>
      <View style={[styles.progressFill, progressFillGradient, { width: progress }]} />
    </View>
  );
}

function CreditScoreBreakdown() {
  const styles = useThemedStyles(createCreditScoreScreenStyles);
  const tc = useCopy();
  const rating = useRatingView();
  return (
    <View style={styles.breakdownSection}>
      <Text style={styles.breakdownTitle}>{tc(webCreditScorePage.breakdownTitle)}</Text>
      {/*
        #1426 — To-do renders FIRST. It used to sit under Completed, so the
        member scrolled past what they had already earned to reach the only
        actionable content on the page. No test asserts render order here.
      */}
      {rating.todoRows.length > 0 ? (
        <>
          <Text style={styles.sectionLabel}>{tc(webCreditScorePage.todoSectionLabel)}</Text>
          <View style={styles.rowStack}>
            {rating.todoRows.map((row) => (
              <ScoreRow
                cta={row.cta}
                href={row.href}
                key={row.label}
                label={row.label}
                pointsValue={row.pointsValue}
                subLabelTemplate={row.subLabelTemplate}
                subLabelValue={row.subLabelValue}
              />
            ))}
          </View>
        </>
      ) : null}

      {rating.completeRows.length > 0 ? (
        <>
          <Text style={[styles.sectionLabel, styles.todoLabel]}>
            {tc(webCreditScorePage.completeSectionLabel)}
          </Text>
          <View style={styles.rowStack}>
            {rating.completeRows.map((row) => (
              <ScoreRow
                complete
                key={row.label}
                label={row.label}
                pointsValue={row.pointsValue}
              />
            ))}
          </View>
        </>
      ) : null}
    </View>
  );
}

function ScoreRow({
  complete = false,
  cta,
  href,
  label,
  pointsValue,
  subLabelTemplate,
  subLabelValue,
}: {
  complete?: boolean;
  cta?: string;
  href?: RatingRowHref;
  label: string;
  pointsValue: number;
  subLabelTemplate?: string;
  subLabelValue?: number;
}) {
  const styles = useThemedStyles(createCreditScoreScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  return (
    <View style={[styles.scoreRow, complete ? styles.scoreRowComplete : styles.scoreRowTodo]}>
      <View style={styles.scoreRowCopy}>
        {/*
          #1426 — the earned/unearned state used to be an emoji glyph prepended
          inside the title <Text>. It is now a real icon, kept as a SIBLING of
          the title rather than merged into it, so `numberOfLines` stays adjacent
          to the scoreRowTitle style prop (pinned by a regex in
          customer-credit-score.render.test.tsx).

          The icons carry no accessibilityLabel on purpose: the obvious label for
          the unearned state is banned from the ready state by
          credit-score-honest-states.render.test.tsx:216, which forbids that word
          appearing as rendered text. Improving this needs new translated copy —
          tracked as a follow-up, not smuggled in here.
        */}
        <View style={styles.scoreRowTitleLine}>
          {complete ? (
            <CheckCircleIcon
              color={colors.primaryDark}
              size={18}
              strokeWidth={typography.iconStrokeWidth}
              weight="fill"
            />
          ) : (
            <LockIcon color={colors.muted} size={18} strokeWidth={typography.iconStrokeWidth} />
          )}
          <Text numberOfLines={2} style={styles.scoreRowTitle}>
            {tc(label)}
          </Text>
        </View>
        {subLabelTemplate !== undefined && subLabelValue !== undefined ? (
          <Text numberOfLines={1} style={styles.scoreRowSub}>
            {fillRowSubLabel(tc(subLabelTemplate), subLabelValue)}
          </Text>
        ) : null}
      </View>
      <View style={styles.pointsWrap}>
        {/* Was rendered bare — the English "pts" showed in Thai unconditionally. */}
        <Text style={styles.pointsText}>
          {fillRowPoints(tc(RATING_ROW_POINTS_TEMPLATE), pointsValue)}
        </Text>
        {cta ? (
          // The destination travels with the row from mapRatingToViewModel.
          // #1426 — this was a ternary comparing the row label against an
          // untranslated English literal declared in another file, with the home
          // tab as its else branch, so 4 of the 5 possible to-do rows sent the
          // member home. /profile/info remains the literal default.
          <Link asChild href={href ?? "/profile/info"}>
            <Pressable hitSlop={8} onPress={() => haptics.impact()} style={styles.rowCta}>
              <Text style={styles.rowCtaText}>{tc(cta)}</Text>
            </Pressable>
          </Link>
        ) : null}
      </View>
    </View>
  );
}

function CreditScoreBenefits() {
  const styles = useThemedStyles(createCreditScoreScreenStyles);
  const tc = useCopy();
  const rating = useRatingView();
  return (
    <View style={styles.benefitsSection}>
      <Text style={styles.benefitsTitle}>{tc(webCreditScorePage.benefitsTitle)}</Text>
      {/*
        #1426 — these lists used to be hardcoded in webDesignParity and had
        drifted from the API config they were meant to mirror (only "Exclusive
        offers" still overlapped). They now come from the tier ladder's
        `benefit_keys`, resolved to translated copy by ratingBenefits.ts. The API
        never sends its benefit PROSE, because Mongo-authored text cannot reach
        this app's build-time translation catalog.
      */}
      <BenefitGroup label={tc(webCreditScorePage.activeBenefitsLabel)}>
        {rating.activeBenefits.map((label) => (
          <BenefitCard active item={{ label }} key={label} />
        ))}
      </BenefitGroup>
      {/*
        The locked label names the tier that unlocks the group, so it is a
        template. Translated here, then filled — BenefitGroup takes final copy so
        this fill cannot be skipped by a translate-inside-the-component.
      */}
      {rating.lockedBenefits.length > 0 ? (
        <BenefitGroup
          label={fillTier(tc(rating.lockedBenefitsLabel), rating.nextTier ?? rating.tier)}
        >
          {rating.lockedBenefits.map((label) => (
            <BenefitCard item={{ label }} key={label} locked />
          ))}
        </BenefitGroup>
      ) : null}
      {webCreditScorePage.comingBenefits.length > 0 ? (
        <BenefitGroup label={tc(webCreditScorePage.comingSoonLabel)}>
          {webCreditScorePage.comingBenefits.map((item) => (
            <BenefitCard item={item} key={item.label} />
          ))}
        </BenefitGroup>
      ) : null}
    </View>
  );
}

/** `label` is FINAL copy — already translated and filled by the caller (#1426). */
function BenefitGroup({ children, label }: { children: ReactNode; label: string }) {
  const styles = useThemedStyles(createCreditScoreScreenStyles);
  return (
    <View style={styles.benefitGroup}>
      <Text style={styles.sectionLabel}>{label}</Text>
      <View style={styles.rowStack}>{children}</View>
    </View>
  );
}

function BenefitCard({
  active = false,
  item,
  locked = false,
}: {
  active?: boolean;
  // `icon` is gone: benefits now arrive as keys from the API ladder and carry no
  // glyph of their own (#1426). State is shown by a real icon below.
  item: { label: string; note?: string; status?: string };
  locked?: boolean;
}) {
  const styles = useThemedStyles(createCreditScoreScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  return (
    <View style={[styles.benefitCard, locked ? styles.benefitCardLocked : null]}>
      <View style={styles.benefitCopy}>
        {/*
          The per-benefit emoji (💰📦🎯🎧✨) is gone with the hardcoded list.
          `numberOfLines` stays adjacent to the benefitTitle style prop, which
          customer-credit-score.render.test.tsx matches as a regex.
        */}
        <Text numberOfLines={2} style={styles.benefitTitle}>
          {tc(item.label)}
        </Text>
        {item.note ? (
          <Text numberOfLines={2} style={styles.benefitNote}>
            {tc(item.note)}
          </Text>
        ) : null}
      </View>
      {active || item.status ? (
        <Text style={[styles.statusPill, active ? styles.statusPillActive : null]}>
          {tc(item.status ?? "Active")}
        </Text>
      ) : (
        // Icon, not the word: credit-score-honest-states.render.test.tsx forbids
        // that word appearing as rendered text in the ready state.
        <LockIcon color={colors.muted} size={16} strokeWidth={typography.iconStrokeWidth} />
      )}
    </View>
  );
}

function CreditScoreBoostCard() {
  const styles = useThemedStyles(createCreditScoreScreenStyles);
  const tc = useCopy();
  const rating = useRatingView();
  return (
    <View style={styles.boostCard}>
      <Text style={styles.boostTitle}>
        {fillPointsAndTier(tc(rating.boostTitle), {
          points: rating.pointsToNext,
          tier: rating.nextTier ?? rating.tier,
        })}
      </Text>
      <Text numberOfLines={3} style={styles.boostBody}>
        {tc(webCreditScorePage.boostBody)}
      </Text>
      {/*
        #1426 — this CTA used to point at the home tab. The verb is "Start
        earning" and the body names the spend and transaction goals, so the member
        needs the brand directory, which is what feeds monthly.spend and
        monthly.transactions.
      */}
      <Link asChild href="/brand">
        <Pressable onPress={() => haptics.impact()} style={styles.boostButton}>
          <Text style={styles.boostButtonText}>{tc(webCreditScorePage.boostCta)}</Text>
        </Pressable>
      </Link>
    </View>
  );
}

// Web-only gradient for the progress fills (from #00aa80 to #00cc99, web parity).
// Ignored on native, where the solid progressFill backgroundColor stands in.
const progressFillGradient = {
  backgroundImage: "linear-gradient(to right, #00AA80, #00CC99)",
} as unknown as ViewStyle;

function createCreditScoreScreenStyles(colors: ThemeColors) {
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
  creditScoreSurfaceSpacing: {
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
    gap: spacing.md,
    padding: spacing.md,
    paddingBottom: 96,
  },
  contentDesktop: {
    alignSelf: "center",
    maxWidth: 672,
    width: "100%",
  },
  heroCard: {
    backgroundColor: colors.card,
    borderColor: colors.border,
    borderRadius: radii.md,
    borderWidth: 1,
    boxShadow: shadows.cardCss,
    overflow: "hidden",
    padding: 20,
  },
  cardTopStrip: {
    backgroundColor: colors.primary,
    height: 6,
    left: 0,
    position: "absolute",
    right: 0,
    top: 0,
  },
  heroLabel: {
    color: colors.muted,
    fontFamily: typography.family,
    fontSize: 14,
    marginTop: 10,
    textAlign: "center",
  },
  scoreStack: {
    alignItems: "center",
    marginTop: spacing.sm,
  },
  scoreValue: {
    // Web parity: text-7xl font-black #103522. The app's typography rule caps weights at
    // 800 (DM Sans ships no true 900), so 800 stands in for the web's font-black.
    color: pickThemed(colors, "#103522", colors.accent),
    fontFamily: typography.family,
    fontSize: 72,
    fontWeight: "800",
    letterSpacing: 0,
    lineHeight: 78,
  },
  progressTrack: {
    backgroundColor: colors.background,
    borderColor: colors.border,
    borderRadius: radii.chip,
    borderWidth: 1,
    height: 12,
    overflow: "hidden",
    width: "100%",
  },
  progressTrackSlim: {
    borderWidth: 0,
    height: 7,
    marginTop: spacing.md,
  },
  progressFill: {
    backgroundColor: colors.primaryDark,
    height: "100%",
  },
  tierLabel: {
    color: colors.accent,
    fontFamily: typography.family,
    fontSize: 18,
    fontWeight: "600",
    marginTop: spacing.md,
    textAlign: "center",
  },
  mutedCenter: {
    color: colors.muted,
    fontFamily: typography.family,
    fontSize: 14,
    lineHeight: 20,
    marginTop: 4,
    textAlign: "center",
  },
  progressCard: {
    backgroundColor: colors.card,
    borderColor: colors.border,
    borderRadius: radii.md,
    borderWidth: 1,
    boxShadow: shadows.cardCss,
    gap: spacing.sm,
    padding: 20,
  },
  progressTitle: {
    color: colors.accent,
    fontFamily: typography.family,
    fontSize: 16,
    fontWeight: "600",
    textAlign: "center",
  },
  progressLabel: {
    color: colors.ink,
    fontFamily: typography.family,
    fontSize: 16,
    fontWeight: "600",
    textAlign: "center",
  },
  breakdownSection: {
    gap: spacing.sm,
  },
  // #1426 — "Earn more points" was 36px and "What you get" 32px, two scales for
  // one job, both competing with the 72px score. Section titles now share ONE
  // value (see benefitsTitle), giving a single hierarchy: score 72 > section 22
  // > body 15 > group label 12.
  breakdownTitle: {
    color: pickThemed(colors, "#103522", colors.accent),
    fontFamily: typography.family,
    fontSize: 22,
    fontWeight: "600",
    lineHeight: 28,
  },
  scoreRowTitleLine: {
    alignItems: "center",
    flexDirection: "row",
    gap: spacing.sm,
  },
  // #1426 tier ladder.
  ladderSection: {
    gap: spacing.sm,
  },
  ladderRow: {
    alignItems: "center",
    backgroundColor: colors.card,
    borderColor: colors.border,
    borderRadius: radii.md,
    borderWidth: 1,
    flexDirection: "row",
    gap: spacing.md,
    paddingHorizontal: spacing.md,
    paddingVertical: 12,
  },
  ladderRowCurrent: {
    backgroundColor: colors.primarySoft,
    borderColor: colors.primaryDark,
  },
  ladderDot: {
    borderRadius: 6,
    height: 12,
    width: 12,
  },
  ladderName: {
    color: colors.ink,
    flex: 1,
    fontFamily: typography.family,
    fontSize: 15,
    fontWeight: "700",
  },
  ladderRange: {
    color: colors.muted,
    fontFamily: typography.family,
    fontSize: 13,
  },
  sectionLabel: {
    color: colors.muted,
    fontFamily: typography.family,
    fontSize: 12,
    fontWeight: "700",
    textTransform: "uppercase",
  },
  todoLabel: {
    marginTop: spacing.sm,
  },
  rowStack: {
    gap: spacing.sm,
  },
  scoreRow: {
    borderColor: colors.border,
    borderRadius: radii.md,
    borderWidth: 1,
    boxShadow: shadows.cardCss,
    flexDirection: "row",
    gap: spacing.md,
    justifyContent: "space-between",
    padding: spacing.md,
  },
  scoreRowComplete: {
    backgroundColor: colors.card,
  },
  scoreRowTodo: {
    backgroundColor: colors.background,
  },
  scoreRowCopy: {
    flex: 1,
    gap: 4,
    minWidth: 0,
  },
  scoreRowTitle: {
    color: colors.ink,
    // flex:1 so the title still wraps to numberOfLines={2} now that it shares a
    // row with the state icon instead of holding the tick inline (#1426).
    flex: 1,
    fontFamily: typography.family,
    fontSize: 15,
    fontWeight: "700",
  },
  scoreRowSub: {
    color: colors.muted,
    fontFamily: typography.family,
    fontSize: 13,
  },
  pointsWrap: {
    alignItems: "flex-end",
    gap: spacing.sm,
  },
  pointsText: {
    color: colors.accent,
    fontFamily: typography.family,
    fontSize: 15,
    fontWeight: "700",
  },
  rowCta: {
    alignItems: "center",
    backgroundColor: colors.card,
    borderColor: colors.primary,
    borderRadius: radii.chip,
    borderWidth: 1,
    justifyContent: "center",
    minHeight: 44,
    paddingHorizontal: spacing.md,
  },
  rowCtaText: {
    color: colors.accent,
    fontFamily: typography.family,
    fontSize: 12,
    fontWeight: "700",
  },
  benefitsSection: {
    gap: spacing.md,
  },
  // Same scale as breakdownTitle on purpose — see the note there.
  benefitsTitle: {
    color: pickThemed(colors, "#103522", colors.accent),
    fontFamily: typography.family,
    fontSize: 22,
    fontWeight: "600",
    lineHeight: 28,
  },
  benefitGroup: {
    gap: spacing.sm,
  },
  benefitCard: {
    alignItems: "center",
    backgroundColor: colors.card,
    borderColor: colors.border,
    borderRadius: radii.md,
    borderWidth: 1,
    boxShadow: shadows.cardCss,
    flexDirection: "row",
    gap: spacing.md,
    justifyContent: "space-between",
    padding: spacing.md,
  },
  benefitCardLocked: {
    opacity: 0.55,
  },
  benefitCopy: {
    flex: 1,
    gap: 4,
    minWidth: 0,
  },
  benefitIcon: {
    fontSize: 16,
  },
  benefitTitle: {
    color: colors.ink,
    fontFamily: typography.family,
    fontSize: 14,
    fontWeight: "500",
  },
  benefitNote: {
    color: colors.muted,
    fontFamily: typography.family,
    fontSize: 12,
  },
  statusPill: {
    backgroundColor: colors.background,
    borderRadius: radii.chip,
    color: colors.muted,
    fontFamily: typography.family,
    fontSize: 12,
    overflow: "hidden",
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  statusPillActive: {
    backgroundColor: colors.primarySoft,
    color: colors.accent,
    fontWeight: "700",
  },
  lockIcon: {
    fontSize: 15,
  },
  boostCard: {
    backgroundColor: colors.primarySoft,
    borderColor: pickThemed(colors, "#B7E7DB", colors.borderStrong),
    borderRadius: radii.md,
    borderWidth: 1,
    padding: 20,
  },
  boostTitle: {
    color: colors.accent,
    fontFamily: typography.family,
    fontSize: 16,
    fontWeight: "700",
    textAlign: "center",
  },
  boostBody: {
    color: colors.ink,
    fontFamily: typography.family,
    fontSize: 14,
    lineHeight: 21,
    marginTop: spacing.sm,
    textAlign: "center",
  },
  boostButton: {
    alignItems: "center",
    backgroundColor: colors.primaryDark,
    borderRadius: 12,
    justifyContent: "center",
    marginTop: spacing.md,
    minHeight: 48,
  },
  boostButtonText: {
    color: colors.white,
    fontFamily: typography.family,
    fontSize: 15,
    fontWeight: "700",
  },
  // Loading / error states. Deliberately plain rather than a shimmering
  // skeleton of the real cards: a skeleton shaped like a score is one render
  // bug away from looking like a score, which is the defect being fixed.
  stateBlock: {
    alignItems: "center",
    backgroundColor: colors.card,
    borderColor: colors.border,
    borderRadius: radii.md,
    borderWidth: 1,
    padding: 24,
  },
  stateTitle: {
    color: colors.ink,
    fontFamily: typography.family,
    fontSize: 16,
    fontWeight: "700",
    textAlign: "center",
  },
  stateBody: {
    color: colors.muted,
    fontFamily: typography.family,
    fontSize: 14,
    lineHeight: 21,
    marginTop: spacing.sm,
    textAlign: "center",
  },
  stateButton: {
    alignItems: "center",
    backgroundColor: colors.primaryDark,
    borderRadius: 12,
    justifyContent: "center",
    marginTop: spacing.md,
    minHeight: 48,
    paddingHorizontal: 28,
  },
  stateButtonText: {
    color: colors.white,
    fontFamily: typography.family,
    fontSize: 15,
    fontWeight: "700",
  },
});
}
