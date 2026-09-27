import { useCallback } from "react";
import { Lock as LockIcon } from "@mobile/theme/icons";
import { Text } from "@mobile/theme/AppText";
import { Platform, Pressable, StyleSheet, View } from "react-native";
import { useRouter } from "expo-router";

import { ProfileSubPageFrame } from "@mobile/components/ProfileSubPageFrame";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { OsGrantChecklistSection } from "@mobile/components/OsGrantChecklistSection";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { LEGAL_GROUP_LABEL } from "@mobile/legal/legalNavigation";
import { useCopy } from "@mobile/i18n/useCopy";
import { webPrivacyCenterPage } from "@mobile/design/webDesignParity";
import {
  resolvePrivacyCenterAcceptAllGrants,
  resolvePrivacyCenterHeroHint,
  resolvePrivacyCenterPurposes,
  resolvePrivacyCenterTurnAllOffGrants,
} from "@mobile/pdpa/consentBannerCopy";
import { InviteRecordSection } from "@mobile/components/InviteRecordSection";
import { savePrivacyCenterConsent } from "@mobile/pdpa/consentDecision";
import { useConsentStore } from "@mobile/pdpa/consentStore";
import type { GranularConsent } from "@mobile/pdpa/cookieConsentStorage";
import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import {
  premiumOutlineButtonStyle,
  premiumOutlineButtonTextStyle,
  premiumPanelCardStyle,
} from "@mobile/theme/premiumPanelCard";
import { motion } from "@mobile/theme/motion";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { radii, spacing, typography } from "@mobile/theme/tokens";
import { sectionHeaderStyle } from "@mobile/theme/sectionHeader";

/**
 * Short marker on a purpose that is not offered yet, plus the hero's state line and its
 * turn-everything-off label. Declared here rather than inline so the Thai-coverage suite can
 * see them — `tc()` resolves Thai by looking the ENGLISH string up, so a literal it cannot
 * find renders English with nothing failing.
 *
 * The state line is ONE template, not concatenated fragments: Thai does not order "N of M"
 * the way English does, and a translator handed the pieces has no way to fix that.
 */
const PRIVACY_NOT_OFFERED_TAG = "Not offered";
const PRIVACY_HERO_STATE_TEMPLATE = "{on} of {total} optional uses are on";
const PRIVACY_TURN_ALL_OFF_LABEL = "Turn all off";

/** Fill an already-translated template. Global replace so a repeated token still renders. */
function fillTemplate(template: string, values: Record<string, string>): string {
  return Object.entries(values).reduce(
    (acc, [key, value]) => acc.split(`{${key}}`).join(value),
    template,
  );
}

type OptionalPurpose = (typeof webPrivacyCenterPage.optionalPurposes)[number];
type OptionalPurposeId = OptionalPurpose["id"];
type UnavailablePurpose = (typeof webPrivacyCenterPage.unavailablePurposes)[number];

function purposeCodeToConsentKey(
  purposeCode: OptionalPurpose["purposeCode"],
): Exclude<keyof GranularConsent, "essential"> {
  return purposeCode;
}

export function CustomerPrivacyCenterScreen() {
  const styles = useThemedStyles(createPrivacyCenterScreenStyles);
  const tc = useCopy();
  const router = useRouter();
  const session = useMobileSessionSnapshot();
  /*
   * The frame's default back row is a fixed link to /profile, which skips whatever the
   * member was actually on: this page is reached from the legal menu's "Consent
   * Preferences" row and from the cookie banner's "Cookie settings" as well as from
   * Profile. Returning to the real previous page is what the owner asked for.
   *
   * The fallback is session-aware because the route is PUBLIC and the cookie banner
   * shows to signed-out visitors — /profile would bounce them to the sign-in screen.
   */
  const goBackFromPrivacyCenter = useCallback(() => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    router.replace(session ? "/profile" : "/");
  }, [router, session]);
  const { consent } = useConsentStore();
  // A save here is a consent decision. On native it also retires the first-run
  // OS consent alert once the server has recorded it, so a member who chose here
  // is not asked again on Home; web keeps its banner behaviour
  // (pdpa/consentDecision.ts). The store re-renders from the save's listeners.
  const saveConsent = (updates: Partial<Omit<GranularConsent, "essential">>) => {
    void savePrivacyCenterConsent(updates, { platformOS: Platform.OS });
  };
  // Native hides the marketing and session-replay rows: both are web-only in
  // effect, and the marketing row is where "advertising measurement cookies"
  // lives — one tap from the consent prompt Apple rejected under 5.1.2(i).
  // See pdpa/consentBannerCopy.ts.
  const optionalPurposes = resolvePrivacyCenterPurposes(Platform.OS);

  const optionalEnabled = (id: OptionalPurposeId): boolean => {
    const purpose = optionalPurposes.find((p) => p.id === id);
    if (!purpose) return false;
    return consent[purposeCodeToConsentKey(purpose.purposeCode)];
  };

  const setOptionalConsent = (id: OptionalPurposeId, enabled: boolean) => {
    const purpose = optionalPurposes.find((p) => p.id === id);
    if (!purpose) return;
    saveConsent({
      [purposeCodeToConsentKey(purpose.purposeCode)]: enabled,
    });
  };

  const allOptionalEnabled = optionalPurposes.every((purpose) =>
    optionalEnabled(purpose.id),
  );

  return (
    /*
     * The shared Profile sub-page layout — see ProfileSubPageFrame. It supplies the back
     * bar, the sheet and the edge-to-edge shell this page used to hand-roll, plus the
     * locked 24/16 rhythm in place of its own gap 28 / paddingBottom 112.
     *
     * The sections sit DIRECTLY under the frame so they take that 24. A single wrapper
     * around them has no gap of its own and swallows the rhythm — which is exactly what
     * happened on the first pass, and the four sections rendered flush.
     */
    <ProfileSubPageFrame
      onBackPress={goBackFromPrivacyCenter}
      /* The bar names the SECTION, not the page (owner call 2026-08-15) — this
         page's own "Consent preferences" heading is the first thing under it. */
      title={tc(LEGAL_GROUP_LABEL)}
    >
      <View style={styles.sectionIntro}>
        <Text style={styles.sectionTitle}>{tc(webPrivacyCenterPage.sectionTitle)}</Text>
        <Text style={styles.microNotice}>{tc(webPrivacyCenterPage.microNotice)}</Text>
      </View>
      <ConsentHeroCard
        allOptionalEnabled={allOptionalEnabled}
        enabledCount={
          optionalPurposes.filter((purpose) => optionalEnabled(purpose.id)).length
        }
        onAcceptAll={() => {
          // Only grant what this platform actually shows — a hidden row must
          // never be switched on by a button the person cannot audit.
          saveConsent(resolvePrivacyCenterAcceptAllGrants(Platform.OS));
        }}
        onTurnAllOff={() => {
          // No platform scoping needed in reverse: turning everything off grants
          // nothing, so there is no hidden row to protect.
          saveConsent(resolvePrivacyCenterTurnAllOffGrants(Platform.OS));
        }}
        total={optionalPurposes.length}
      />
      <View style={styles.optionalSection}>
        <Text style={styles.optionalTitle}>{tc(webPrivacyCenterPage.optionalTitle)}</Text>
        <View style={styles.optionalStack}>
          {optionalPurposes.map((purpose) => (
            <OptionalConsentCard
              enabled={optionalEnabled(purpose.id)}
              key={purpose.id}
              onToggle={() =>
                setOptionalConsent(purpose.id, !optionalEnabled(purpose.id))
              }
              purpose={purpose}
            />
          ))}
          {webPrivacyCenterPage.unavailablePurposes.map((purpose) => (
            <UnavailableConsentCard key={purpose.id} purpose={purpose} />
          ))}
        </View>
      </View>
      <RequiredConsentCard />
      {/*
       * The invite record sits after the PDPA purposes and before the OS
       * grants: it is our own record of this device, not a consent decision and
       * not a system permission. It renders nothing unless one exists.
       */}
      <InviteRecordSection />
      {/*
       * OS grants sit AFTER PDPA Consent Preferences on purpose (#2652):
       * in-app PDPA toggles and system permission status are separate layers.
       * Read-only checklist — never requests a new OS grant from this screen.
       */}
      <OsGrantChecklistSection />
    </ProfileSubPageFrame>
  );
}

/**
 * The hero (founder call 2026-08-14, option 3 of three shown in preview).
 *
 * It used to offer one tap to switch every optional purpose ON and no way to switch them
 * back — withdrawing meant finding each switch below — and once everything was on the
 * button greyed out, leaving a card the member could not act on at all. Easy to grant and
 * harder to withdraw is the asymmetry PDPA consent rules exist to prevent.
 *
 * Now the card says where the member stands and its ONE button always has somewhere to go.
 *
 * The generic benefits paragraph is gone; the platform-aware hint stays. That order matters
 * — the hint is the FACTUAL disclosure of what a tap turns on, and it differs by platform
 * because native shows only analytics. Dropping it to shorten the card would tell a native
 * member that marketing and session replay were enabled when they were not.
 */
function ConsentHeroCard({
  allOptionalEnabled,
  enabledCount,
  onAcceptAll,
  onTurnAllOff,
  total,
}: {
  allOptionalEnabled: boolean;
  enabledCount: number;
  onAcceptAll: () => void;
  onTurnAllOff: () => void;
  total: number;
}) {
  const styles = useThemedStyles(createPrivacyCenterScreenStyles);
  const tc = useCopy();
  return (
    <View style={styles.heroCard}>
      <Text style={styles.heroTitle}>{tc(webPrivacyCenterPage.hero.title)}</Text>
      {/* The web hint names marketing and session replay; native shows neither. */}
      <Text style={styles.heroHint}>{tc(resolvePrivacyCenterHeroHint(Platform.OS))}</Text>
      <View style={styles.heroStateRow}>
        <View
          style={[styles.heroStateDot, enabledCount > 0 ? styles.heroStateDotOn : null]}
        />
        <Text style={styles.heroStateText}>
          {fillTemplate(tc(PRIVACY_HERO_STATE_TEMPLATE), {
            on: String(enabledCount),
            total: String(total),
          })}
        </Text>
      </View>
      <MotionPressable
        accessibilityRole="button"
        hoverLift={false}
        onPress={allOptionalEnabled ? onTurnAllOff : onAcceptAll}
        pressScale={motion.scale.subtlePress}
        style={[styles.acceptButton, allOptionalEnabled ? styles.acceptButtonQuiet : null]}
      >
        <Text
          style={[
            styles.acceptButtonText,
            allOptionalEnabled ? styles.acceptButtonTextQuiet : null,
          ]}
        >
          {allOptionalEnabled
            ? tc(PRIVACY_TURN_ALL_OFF_LABEL)
            : tc(webPrivacyCenterPage.hero.actionLabel)}
        </Text>
      </MotionPressable>
    </View>
  );
}

function OptionalConsentCard({
  enabled,
  onToggle,
  purpose,
}: {
  enabled: boolean;
  onToggle: () => void;
  purpose: OptionalPurpose;
}) {
  const styles = useThemedStyles(createPrivacyCenterScreenStyles);
  const tc = useCopy();
  return (
    /*
     * The switch sits beside the title it controls — it used to be bottom-right, a whole
     * description away, with an "On"/"Off" word repeating what the switch already showed.
     * An enabled purpose is tinted so a member can see what they agreed to without reading
     * a word, which is the one question this screen exists to answer.
     *
     * The tint is an ADDITION, never the signal on its own (WCAG 1.4.1): the thumb's
     * position encodes on/off, and assistive tech reads `accessibilityState`.
     */
    <View style={[styles.optionalCard, enabled ? styles.optionalCardOn : null]}>
      <View style={styles.optionalHeader}>
        <Text
          style={[styles.optionalCardTitle, enabled ? styles.optionalCardTitleOn : null]}
        >
          {tc(purpose.title)}
        </Text>
        <Pressable
          accessibilityLabel={tc(purpose.title)}
          accessibilityRole="switch"
          accessibilityState={{ checked: enabled }}
          onPress={onToggle}
          style={styles.toggleRow}
        >
          <View style={[styles.toggleTrack, enabled ? styles.toggleTrackOn : null]}>
            <View style={[styles.toggleThumb, enabled ? styles.toggleThumbOn : null]} />
          </View>
        </Pressable>
      </View>
      <Text style={styles.optionalCardDescription}>{tc(purpose.description)}</Text>
    </View>
  );
}

function UnavailableConsentCard({ purpose }: { purpose: UnavailablePurpose }) {
  const styles = useThemedStyles(createPrivacyCenterScreenStyles);
  const tc = useCopy();
  return (
    <View style={[styles.optionalCard, styles.unavailableCard]}>
      {/* A TAG, not a switch showing "Off". This purpose carries no consent decision at
          all, and a disabled switch reading "Off" implies the member chose that — a claim
          about consent, which is the one thing this screen must never fake. */}
      <View style={styles.optionalHeader}>
        <Text style={styles.optionalCardTitle}>{tc(purpose.title)}</Text>
        <Text accessibilityRole="text" style={styles.notOfferedTag}>
          {tc(PRIVACY_NOT_OFFERED_TAG)}
        </Text>
      </View>
      <Text style={styles.optionalCardDescription}>{tc(purpose.description)}</Text>
      <Text style={styles.unavailableNote}>{tc(purpose.note)}</Text>
    </View>
  );
}

function RequiredConsentCard() {
  const styles = useThemedStyles(createPrivacyCenterScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  return (
    <View style={styles.requiredCard}>
      <View style={styles.requiredHeader}>
        <LockIcon color={colors.primaryDark} size={22} strokeWidth={typography.iconStrokeWidth} />
        <Text style={styles.requiredTitle}>{tc(webPrivacyCenterPage.required.title)}</Text>
        <View style={styles.requiredBadge}>
          <Text style={styles.requiredBadgeText}>{tc(webPrivacyCenterPage.required.badge)}</Text>
        </View>
      </View>
      <Text style={styles.requiredBody}>{tc(webPrivacyCenterPage.required.description)}</Text>
    </View>
  );
}

function createPrivacyCenterScreenStyles(colors: ThemeColors) {
  return StyleSheet.create({
  sectionIntro: {
    gap: 6,
  },
  sectionTitle: sectionHeaderStyle(colors),
  microNotice: {
    color: colors.muted,
    fontFamily: typography.family,
    fontSize: 20,
    lineHeight: 27,
  },
  heroCard: premiumPanelCardStyle(colors, {
    gap: spacing.sm,
    padding: spacing.lg,
  }),
  heroTitle: {
    color: colors.ink,
    fontFamily: typography.family,
    fontSize: typography.title,
    fontWeight: "700",
    lineHeight: typography.titleLineHeight,
  },
  acceptButton: premiumOutlineButtonStyle(colors),
  acceptButtonText: premiumOutlineButtonTextStyle(colors),
  heroHint: {
    color: colors.muted,
    fontFamily: typography.family,
    fontSize: 17,
    lineHeight: 22,
  },
  heroStateRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: spacing.xs,
  },
  heroStateDot: {
    backgroundColor: colors.border,
    borderRadius: 4,
    height: 8,
    width: 8,
  },
  heroStateDotOn: {
    backgroundColor: colors.primary,
  },
  heroStateText: {
    color: colors.muted,
    fontFamily: typography.family,
    fontSize: 15,
  },
  /** The turn-everything-off face of the same button: same size, quieter edge. */
  acceptButtonQuiet: {
    borderColor: colors.border,
    boxShadow: "none",
  },
  acceptButtonTextQuiet: {
    color: colors.muted,
  },
  optionalSection: {
    gap: 8,
  },
  optionalTitle: sectionHeaderStyle(colors),
  optionalStack: {
    gap: 14,
  },
  /**
   * Shorter since 2026-08-14: the switch moved up beside the title, so the card no longer
   * needs 24pt padding and a 150pt floor to hold a control stranded at the bottom.
   */
  optionalCard: premiumPanelCardStyle(colors, {
    gap: spacing.xs,
    padding: spacing.md,
  }),
  /** An enabled purpose, tinted. Never the ONLY signal — see the card's comment. */
  optionalCardOn: {
    backgroundColor: pickThemed(colors, "#F1FFFC", colors.primarySoft),
    borderColor: pickThemed(colors, "#CDEAE0", colors.primaryDark),
  },
  optionalHeader: {
    alignItems: "center",
    flexDirection: "row",
    gap: spacing.sm,
  },
  notOfferedTag: {
    backgroundColor: colors.fieldMuted,
    borderRadius: radii.chip,
    color: colors.muted,
    fontFamily: typography.family,
    fontSize: 13,
    fontWeight: "700",
    overflow: "hidden",
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  unavailableCard: {
    opacity: 0.72,
  },
  optionalCardTitle: {
    color: colors.ink,
    flex: 1,
    fontFamily: typography.family,
    fontSize: typography.body,
    fontWeight: "600",
    lineHeight: 23,
    minWidth: 0,
  },
  optionalCardTitleOn: {
    color: colors.primaryDark,
  },
  optionalCardDescription: {
    color: colors.muted,
    fontFamily: typography.family,
    fontSize: 17,
    lineHeight: 25,
  },
  unavailableNote: {
    color: colors.muted,
    fontFamily: typography.family,
    fontSize: 15,
    fontStyle: "italic",
    lineHeight: 21,
  },
  toggleRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: spacing.sm,
  },
  toggleTrack: {
    backgroundColor: colors.border,
    borderRadius: radii.chip,
    height: 24,
    justifyContent: "center",
    paddingHorizontal: 2,
    width: 48,
  },
  toggleTrackOn: {
    backgroundColor: colors.primaryDark,
  },
  toggleThumb: {
    // White in BOTH themes — the knob must contrast with the track, not
    // recede into the card (dark-mode colors.field made it invisible).
    backgroundColor: colors.white,
    borderRadius: radii.chip,
    boxShadow: pickThemed(colors, "0 1px 4px rgba(16, 37, 63, 0.2)", "none"),
    height: 28,
    marginLeft: -2,
    width: 28,
  },
  toggleThumbOn: {
    marginLeft: 20,
  },
  requiredCard: premiumPanelCardStyle(colors, {
    gap: spacing.sm,
    padding: spacing.lg,
  }),
  requiredHeader: {
    alignItems: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.sm,
  },
  requiredTitle: {
    color: colors.ink,
    flexShrink: 1,
    fontFamily: typography.family,
    fontSize: typography.body,
    fontWeight: "600",
    lineHeight: 23,
  },
  requiredBadge: {
    backgroundColor: pickThemed(colors, "#CFF5EA", colors.primarySoft),
    borderRadius: radii.chip,
    paddingHorizontal: 10,
    paddingVertical: 3,
  },
  requiredBadgeText: {
    color: colors.primaryDark,
    fontFamily: typography.family,
    fontSize: 13,
    fontWeight: "700",
  },
  requiredBody: {
    color: colors.muted,
    fontFamily: typography.family,
    fontSize: 15,
    lineHeight: 21,
  },
});
}
