import { Link } from "expo-router";
import { ChevronLeft as ChevronLeftIcon, Lock as LockIcon } from "@mobile/theme/icons";
import type { ReactNode } from "react";
import { Platform, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";

import { AccountPageShell } from "@mobile/components/AccountPageShell";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { useCopy } from "@mobile/i18n/useCopy";
import { mobileShellLayout, webPrivacyCenterPage } from "@mobile/design/webDesignParity";
import {
  resolvePrivacyCenterAcceptAllGrants,
  resolvePrivacyCenterHeroHint,
  resolvePrivacyCenterPurposes,
} from "@mobile/pdpa/consentBannerCopy";
import { useConsentStore } from "@mobile/pdpa/consentStore";
import type { GranularConsent } from "@mobile/pdpa/cookieConsentStorage";
import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import {
  premiumOutlineButtonDisabledStyle,
  premiumOutlineButtonStyle,
  premiumOutlineButtonTextDisabledStyle,
  premiumOutlineButtonTextStyle,
  premiumPanelCardStyle,
} from "@mobile/theme/premiumPanelCard";
import { motion } from "@mobile/theme/motion";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { radii, shadows, spacing, typography } from "@mobile/theme/tokens";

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
  const { width } = useWindowDimensions();
  const isDesktop = width >= mobileShellLayout.desktopBreakpoint;
  const { consent, updateConsent } = useConsentStore();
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
    void updateConsent({
      [purposeCodeToConsentKey(purpose.purposeCode)]: enabled,
    });
  };

  const allOptionalEnabled = optionalPurposes.every((purpose) =>
    optionalEnabled(purpose.id),
  );

  return (
    <PrivacyCenterSubPage>
      <View style={styles.privacyTintShell}>
        {/* Mobile-only back link — on desktop the persistent sidebar handles navigation
            (web parity: the SubPage topbar is md:hidden). */}
        {isDesktop ? null : <PrivacyCenterTopBar />}
        <View style={styles.content}>
          <View style={styles.sectionIntro}>
            <Text style={styles.sectionTitle}>{tc(webPrivacyCenterPage.sectionTitle)}</Text>
            <Text style={styles.microNotice}>{tc(webPrivacyCenterPage.microNotice)}</Text>
          </View>
          <ConsentHeroCard
            allOptionalEnabled={allOptionalEnabled}
            onAcceptAll={() => {
              // Only grant what this platform actually shows — a hidden row must
              // never be switched on by a button the person cannot audit.
              void updateConsent(resolvePrivacyCenterAcceptAllGrants(Platform.OS));
            }}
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
        </View>
      </View>
    </PrivacyCenterSubPage>
  );
}

function PrivacyCenterSubPage({ children }: { children: ReactNode }) {
  const styles = useThemedStyles(createPrivacyCenterScreenStyles);
  const tc = useCopy();
  return (
    <AccountPageShell activeRouteId="profile" showTitle={false} title={tc(webPrivacyCenterPage.title)}>
      <View style={[styles.surface, styles.privacyCenterSurfaceSpacing]}>{children}</View>
    </AccountPageShell>
  );
}

function PrivacyCenterTopBar() {
  const styles = useThemedStyles(createPrivacyCenterScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  return (
    <Link asChild href="/profile">
      <Pressable accessibilityRole="link" style={styles.topBar}>
        <ChevronLeftIcon color={colors.accent} size={28} strokeWidth={typography.iconStrokeWidth} />
        <Text style={styles.topBarTitle}>{tc(webPrivacyCenterPage.title)}</Text>
      </Pressable>
    </Link>
  );
}

function ConsentHeroCard({
  allOptionalEnabled,
  onAcceptAll,
}: {
  allOptionalEnabled: boolean;
  onAcceptAll: () => void;
}) {
  const styles = useThemedStyles(createPrivacyCenterScreenStyles);
  const tc = useCopy();
  return (
    <View style={styles.heroCard}>
      <View style={styles.heroCopy}>
        <Text style={styles.heroTitle}>{tc(webPrivacyCenterPage.hero.title)}</Text>
        <Text style={styles.heroBody}>{tc(webPrivacyCenterPage.hero.body)}</Text>
      </View>
      <MotionPressable
        accessibilityRole="button"
        disabled={allOptionalEnabled}
        hoverLift={false}
        onPress={onAcceptAll}
        pressScale={motion.scale.subtlePress}
        style={[styles.acceptButton, allOptionalEnabled ? styles.acceptButtonDisabled : null]}
      >
        <Text
          style={[
            styles.acceptButtonText,
            allOptionalEnabled ? styles.acceptButtonTextDisabled : null,
          ]}
        >
          {allOptionalEnabled
            ? tc(webPrivacyCenterPage.hero.allEnabledLabel)
            : tc(webPrivacyCenterPage.hero.actionLabel)}
        </Text>
      </MotionPressable>
      {/* The web hint names marketing and session replay; native shows neither. */}
      <Text style={styles.heroHint}>{tc(resolvePrivacyCenterHeroHint(Platform.OS))}</Text>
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
    <View style={styles.optionalCard}>
      <View style={styles.optionalCopy}>
        <Text style={styles.optionalCardTitle}>{tc(purpose.title)}</Text>
        <Text style={styles.optionalCardDescription}>{tc(purpose.description)}</Text>
      </View>
      <Pressable
        accessibilityLabel={tc(purpose.title)}
        accessibilityRole="switch"
        accessibilityState={{ checked: enabled }}
        onPress={onToggle}
        style={styles.toggleRow}
      >
        <Text style={styles.toggleLabel}>
          {enabled ? tc(webPrivacyCenterPage.onLabel) : tc(webPrivacyCenterPage.offLabel)}
        </Text>
        <View style={[styles.toggleTrack, enabled ? styles.toggleTrackOn : null]}>
          <View style={[styles.toggleThumb, enabled ? styles.toggleThumbOn : null]} />
        </View>
      </Pressable>
    </View>
  );
}

function UnavailableConsentCard({ purpose }: { purpose: UnavailablePurpose }) {
  const styles = useThemedStyles(createPrivacyCenterScreenStyles);
  const tc = useCopy();
  return (
    <View style={[styles.optionalCard, styles.unavailableCard]}>
      <View style={styles.optionalCopy}>
        <Text style={styles.optionalCardTitle}>{tc(purpose.title)}</Text>
        <Text style={styles.optionalCardDescription}>{tc(purpose.description)}</Text>
        <Text style={styles.unavailableNote}>{tc(purpose.note)}</Text>
      </View>
      <View
        accessibilityLabel={tc(purpose.title)}
        accessibilityRole="text"
        accessibilityState={{ disabled: true }}
        style={styles.toggleRow}
      >
        <Text style={styles.toggleLabel}>{tc(webPrivacyCenterPage.offLabel)}</Text>
        <View style={[styles.toggleTrack, styles.toggleTrackDisabled]}>
          <View style={styles.toggleThumb} />
        </View>
      </View>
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
  surface: {
    backgroundColor: colors.card,
    borderColor: colors.border,
    borderRadius: 24,
    borderWidth: 1,
    boxShadow: shadows.cardCss,
    overflow: "hidden",
    width: "100%",
  },
  privacyCenterSurfaceSpacing: {
    marginTop: 18,
  },
  privacyTintShell: {
    backgroundColor: "transparent",
    minHeight: 780,
    width: "100%",
  },
  topBar: {
    alignItems: "center",
    backgroundColor: colors.card,
    borderBottomColor: colors.border,
    borderBottomWidth: 1,
    flexDirection: "row",
    gap: spacing.md,
    minHeight: 66,
    paddingHorizontal: spacing.md,
    paddingVertical: 14,
  },
  topBarTitle: {
    color: colors.accent,
    fontFamily: typography.family,
    fontSize: 24,
    fontWeight: "700",
    lineHeight: 30,
  },
  content: {
    gap: 28,
    paddingBottom: 112,
    paddingHorizontal: spacing.md,
    paddingTop: 24,
  },
  sectionIntro: {
    gap: 6,
  },
  sectionTitle: {
    color: colors.accent,
    fontFamily: typography.family,
    fontSize: 22,
    fontWeight: "700",
    lineHeight: 29,
  },
  microNotice: {
    color: colors.muted,
    fontFamily: typography.family,
    fontSize: 17,
    lineHeight: 27,
  },
  heroCard: premiumPanelCardStyle(colors, {
    gap: spacing.sm,
    padding: spacing.lg,
  }),
  heroCopy: {
    gap: spacing.xs,
  },
  heroTitle: {
    color: colors.ink,
    fontFamily: typography.family,
    fontSize: typography.title,
    fontWeight: "700",
    lineHeight: typography.titleLineHeight,
  },
  heroBody: {
    color: colors.muted,
    fontFamily: typography.family,
    fontSize: typography.body,
    lineHeight: typography.bodyLineHeight,
  },
  acceptButton: premiumOutlineButtonStyle(colors),
  acceptButtonDisabled: premiumOutlineButtonDisabledStyle(colors),
  acceptButtonText: premiumOutlineButtonTextStyle(colors),
  acceptButtonTextDisabled: premiumOutlineButtonTextDisabledStyle(colors),
  heroHint: {
    color: colors.muted,
    fontFamily: typography.family,
    fontSize: 15,
    lineHeight: 22,
  },
  optionalSection: {
    gap: 8,
  },
  optionalTitle: {
    color: colors.accent,
    fontFamily: typography.family,
    fontSize: 21,
    fontWeight: "500",
    lineHeight: 28,
  },
  optionalStack: {
    gap: 14,
  },
  optionalCard: premiumPanelCardStyle(colors, {
    gap: spacing.lg,
    minHeight: 150,
    padding: spacing.lg,
  }),
  unavailableCard: {
    opacity: 0.72,
  },
  optionalCopy: {
    gap: spacing.sm,
  },
  optionalCardTitle: {
    color: colors.ink,
    fontFamily: typography.family,
    fontSize: typography.body,
    fontWeight: "600",
    lineHeight: 23,
  },
  optionalCardDescription: {
    color: colors.muted,
    fontFamily: typography.family,
    fontSize: 16,
    lineHeight: 25,
  },
  unavailableNote: {
    color: colors.muted,
    fontFamily: typography.family,
    fontSize: 14,
    fontStyle: "italic",
    lineHeight: 21,
  },
  toggleRow: {
    alignItems: "center",
    alignSelf: "flex-end",
    flexDirection: "row",
    gap: spacing.sm,
  },
  toggleLabel: {
    color: colors.muted,
    fontFamily: typography.family,
    fontSize: 16,
    lineHeight: 22,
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
  toggleTrackDisabled: {
    opacity: 0.55,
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
    fontSize: 12,
    fontWeight: "700",
  },
  requiredBody: {
    color: colors.muted,
    fontFamily: typography.family,
    fontSize: 14,
    lineHeight: 21,
  },
});
}
