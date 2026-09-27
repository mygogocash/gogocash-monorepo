import { useCallback, useEffect, useState } from "react";

import { reportReferralStep } from "@mobile/auth/referralStep";
import { getMobileEnv } from "@mobile/config/env";
import { useRouter } from "expo-router";
import {
  Cookie as CookieIcon,
  ShieldCheck as ShieldCheckIcon,
} from "@mobile/theme/icons";
import { Text } from "@mobile/theme/AppText";
import {
  Platform,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import Svg, { Path } from "react-native-svg";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { webCookieConsentBanner } from "@mobile/design/webDesignParity";
import { useSuppressHostedBottomNav } from "@mobile/navigation/bottomNavHost";
import {
  resolveBannerAcceptGrants,
  resolveConsentBannerCopy,
  resolveConsentPolicyHref,
} from "@mobile/pdpa/consentBannerCopy";
import { useCopy } from "@mobile/i18n/useCopy";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { recordThenSaveOnboardingConsent } from "@mobile/pdpa/consentDecision";
import {
  readCookieConsentDismissed,
  readCookieConsentDismissedSync,
  writeAnalyticsConsent,
  writeCookieConsentDismissed,
  writeGranularConsent,
} from "@mobile/pdpa/cookieConsentStorage";
import { motion } from "@mobile/theme/motion";
import { darkColors, type ThemeColors } from "@mobile/theme/colorPalettes";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { radii, typography } from "@mobile/theme/tokens";

/**
 * Ceiling for the native consent sheet, as a fraction of the viewport (#1331).
 * The banner is the first-run gate on top of home, auth and the legal screens,
 * so it must never grow tall enough to bury the surface behind it: on iOS a
 * user who cannot reach the CTAs cannot dismiss the overlay, and an undismissed
 * overlay sits on the login form forever. Copy scrolls inside the cap; the CTAs
 * live outside it and stay on screen at any text size or copy length.
 */
const MOBILE_MAX_HEIGHT_RATIO = 0.6;

/**
 * Shared by the Settings link's label and its outbound arrow so the two can
 * never drift apart — matches the white the consent buttons already use.
 */
const SETTINGS_LINK_COLOR = "rgba(255,255,255,0.92)";

/**
 * Outbound arrow for the Settings link. Settings is the one action here that
 * does not resolve consent — it navigates to /privacy-center — so it carries
 * the standard "leaves this surface" cue rather than looking like a third
 * choice competing with Reject and Accept.
 */
function CookieSettingsArrow({ color }: { color: string }) {
  return (
    <Svg fill="none" height={13} viewBox="0 0 16 16" width={13}>
      <Path
        d="M4.5 11.5 11.5 4.5"
        stroke={color}
        strokeLinecap="round"
        strokeWidth={2}
      />
      <Path
        d="M5.75 4.5h5.75v5.75"
        stroke={color}
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth={2}
      />
    </Svg>
  );
}

/**
 * Floor for the gap between the last CTA and the screen edge on hardware with no
 * home indicator. On an iPhone that has one, the real 34pt `insets.bottom` wins,
 * which is what the acceptance criteria mean by "height fits content plus
 * safe-area padding" — the previous flat 24pt was simply unaware of the inset.
 */
const MIN_BOTTOM_INSET = 12;

function resolveInitialVisible(): boolean {
  if (Platform.OS === "web") {
    return !readCookieConsentDismissedSync();
  }
  return false;
}

function dispatchCookieDismissedEvent() {
  if (
    typeof window === "undefined" ||
    typeof window.dispatchEvent !== "function" ||
    typeof CustomEvent !== "function"
  ) {
    return;
  }

  window.dispatchEvent(new CustomEvent(webCookieConsentBanner.dismissedEventName));
}

/**
 * Web-only since 2026-09-27 (owner decision). On iOS and Android the first-run
 * PDPA consent is the OS-native alert, raised from Home by
 * `useNativeConsentAlert` (pdpa/useNativeConsentAlert.ts), so the in-app sheet
 * renders nothing there — on every screen that mounts it. The web sheet below is
 * unchanged.
 */
export function CustomerCookieConsentBanner({ isDesktop }: { isDesktop: boolean }) {
  if (Platform.OS !== "web") {
    return null;
  }
  return <CookieConsentBannerSheet isDesktop={isDesktop} />;
}

function CookieConsentBannerSheet({ isDesktop }: { isDesktop: boolean }) {
  // Native says nothing about cookies — there are none in the binary (App Review
  // 5.1.2(i), 2026-08-13). See pdpa/consentBannerCopy.ts for the full reasoning.
  const copy = resolveConsentBannerCopy(Platform.OS);
  const ConsentIcon = Platform.OS === "web" ? CookieIcon : ShieldCheckIcon;
  const styles = useThemedStyles(createCookieConsentBannerStyles);
  const tc = useCopy();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const [visible, setVisible] = useState(resolveInitialVisible);
  const [hydrated, setHydrated] = useState(Platform.OS === "web");
  /*
   * This banner is `position: "absolute"; bottom: 0` inside the scene. Inside
   * (tabs) the dock is no longer a sibling in that scene — it is rendered by
   * the layout, after <Tabs>, so it paints over these buttons whatever zIndex
   * this asks for. Stand it down while the banner is up; outside (tabs) the
   * hook is inert and the zIndex below still does the work.
   */
  useSuppressHostedBottomNav(hydrated && visible);
  // A consent decision is only dismissed once the server confirms the write
  // (prod-readiness F13 — never silently lose consent). The failure path used to
  // be completely silent: the banner just stayed put, so the CTA read as a dead
  // button and the overlay sat on the login form forever (#1331). Surface it.
  const [writeFailed, setWriteFailed] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (Platform.OS === "web") {
      return;
    }

    let active = true;
    void (async () => {
      const dismissed = await readCookieConsentDismissed();
      if (active) {
        setVisible(!dismissed);
        setHydrated(true);
      }
    })();

    return () => {
      active = false;
    };
  }, []);

  const dismissCookieBanner = useCallback(() => {
    void writeCookieConsentDismissed();
    setVisible(false);
    dispatchCookieDismissedEvent();
  }, []);

  // The banner is on screen. Reported once per mount, and only for a visit that
  // came from an invitation — this is the step every later one is measured
  // against, so a friend who leaves without answering still counts as reaching
  // it rather than disappearing between two bars.
  useEffect(() => {
    if (!hydrated || !visible) return;
    reportReferralStep({ apiUrl: getMobileEnv().apiUrl, step: "consent_shown" });
  }, [hydrated, visible]);

  const acceptCookieBanner = useCallback(() => {
    // An invited friend answering the box IS the funnel's biggest step. Reports
    // nothing for a visit that came from no invitation.
    reportReferralStep({
      apiUrl: getMobileEnv().apiUrl,
      step: "consent_accepted",
    });
    // prod-readiness F13: persist consent to the real API and only mark the
    // banner dismissed once the server confirms it — previously this POSTed to a
    // non-existent web-relative `/api/pdpa/consent`, swallowed the 404, and
    // dismissed regardless, so consent was never recorded.
    // On web "Accept all cookies" grants product + marketing analytics (GA/Ads).
    // On native the affirmative button grants product analytics ONLY: marketing
    // maps to the GA destination, which is web-only, so granting it on iOS would
    // record an ad-adjacent consent that nothing consumes. Session replay stays
    // opt-in via Privacy Center on every platform (more invasive surface).
    const grants = resolveBannerAcceptGrants(Platform.OS);
    // PDPA demonstrability: the audit row must name the wording the person
    // actually saw, and the two platforms no longer show the same prompt.
    const surface = Platform.OS === "web" ? "web" : "app";
    void (async () => {
      setSubmitting(true);
      setWriteFailed(false);
      // IN_APP_ONBOARDING audit row first; the local save runs only once the
      // server confirmed it (pdpa/consentDecision.ts).
      const saved = await recordThenSaveOnboardingConsent({
        purposes: [
          {
            consentText: `Essential cashback & contract — banner accept (${surface})`,
            granted: true,
            purposeCode: "CASHBACK_TRACKING",
          },
          {
            consentText: `Product analytics — banner accept (${surface})`,
            granted: grants.product_analytics,
            purposeCode: "ANALYTICS_TRACKING",
          },
          ...(grants.marketing_analytics
            ? [
                {
                  consentText: `Marketing analytics — banner accept (${surface})`,
                  granted: true,
                  purposeCode: "marketing_analytics",
                },
              ]
            : []),
        ],
        // PDPA: persist grants so PostHog + GA may initialize on the next load.
        // skipRemote: the audit row was just written.
        save: () =>
          writeGranularConsent(
            {
              product_analytics: grants.product_analytics,
              marketing_analytics: grants.marketing_analytics,
            },
            { skipRemote: true },
          ),
      });
      setSubmitting(false);
      if (saved) {
        dismissCookieBanner();
        return;
      }
      setWriteFailed(true);
    })();
  }, [dismissCookieBanner]);

  const openCookieSettings = useCallback(() => {
    // Granular settings live on /privacy-center — do not silently decline.
    router.push("/privacy-center");
  }, [router]);

  const rejectNonEssential = useCallback(() => {
    // A refusal is the single most important row in the funnel: it is the
    // largest drop-off, and gating it out would leave us blind exactly there.
    reportReferralStep({
      apiUrl: getMobileEnv().apiUrl,
      step: "consent_declined",
    });
    const surface = Platform.OS === "web" ? "web" : "app";
    void (async () => {
      setSubmitting(true);
      setWriteFailed(false);
      const saved = await recordThenSaveOnboardingConsent({
        purposes: [
          {
            consentText: `Essential cashback & contract — reject non-essential (${surface})`,
            granted: true,
            purposeCode: "CASHBACK_TRACKING",
          },
          {
            consentText: `Product analytics — reject non-essential (${surface})`,
            granted: false,
            purposeCode: "ANALYTICS_TRACKING",
          },
          {
            consentText: `Marketing analytics — banner decline (${surface})`,
            granted: false,
            purposeCode: "marketing_analytics",
          },
        ],
        save: () => writeAnalyticsConsent(false, { skipRemote: true }),
      });
      setSubmitting(false);
      if (saved) {
        dismissCookieBanner();
        return;
      }
      setWriteFailed(true);
    })();
  }, [dismissCookieBanner]);

  const openConsentPolicyDoc = useCallback(() => {
    // #1877: web lands on the Cookies Notice (the sentence promises "the
    // cookies we use"); native keeps the Privacy Notice — it sets no cookies
    // and its copy deliberately carries no cookie language (App Review 5.1.2(i)).
    router.push(resolveConsentPolicyHref(Platform.OS));
  }, [router]);

  if (!hydrated || !visible) {
    return null;
  }

  const textCluster = (
    <View
      style={[
        styles.cookieTextCluster,
        isDesktop ? styles.cookieTextClusterDesktop : styles.cookieTextClusterMobile,
      ]}
    >
      <View style={[styles.cookieIconWrap, isDesktop ? null : styles.cookieIconWrapMobile]}>
        {/* A cookie glyph over "we do not track you" is the same defect as the
            old wording, so native draws a shield instead. */}
        <ConsentIcon color="#F4C430" size={isDesktop ? 34 : 28} strokeWidth={2} />
      </View>
      <View style={styles.cookieCopy}>
        <Text style={[styles.cookieTitle, isDesktop ? null : styles.cookieTitleMobile]}>
          {tc(copy.title)}
        </Text>
        <Text style={[styles.cookieBody, isDesktop ? null : styles.cookieBodyMobile]}>
          {tc(copy.bodyPart1)}
          <Text onPress={openConsentPolicyDoc} style={styles.cookiePrivacyLink}>
            {tc(copy.privacyNoticeLabel)}
          </Text>
          {tc(copy.bodyPart2)}
        </Text>
      </View>
    </View>
  );

  return (
    <View
      accessibilityLabel={tc(copy.title)}
      accessibilityRole="alert"
      style={[
        styles.cookieBanner,
        isDesktop
          ? null
          : { maxHeight: Math.round(windowHeight * MOBILE_MAX_HEIGHT_RATIO) },
      ]}
    >
      <View
        style={[
          styles.cookieBannerContent,
          isDesktop ? styles.cookieBannerContentDesktop : styles.cookieBannerContentMobile,
          // Height fits content plus the real safe area instead of a flat 24pt,
          // so the last CTA always clears the iOS home indicator (#1331).
          { paddingBottom: Math.max(insets.bottom, isDesktop ? 24 : MIN_BOTTOM_INSET) },
        ]}
      >
        {isDesktop ? (
          textCluster
        ) : (
          // Only the copy scrolls. The CTA stack below is a sibling, never a
          // child, so it can never be pushed below the fold by long copy or a
          // large Dynamic Type setting.
          <ScrollView
            bounces={false}
            contentContainerStyle={styles.cookieCopyScrollContent}
            showsVerticalScrollIndicator={false}
            style={styles.cookieCopyScroll}
          >
            {textCluster}
          </ScrollView>
        )}
        {writeFailed ? (
          <Text accessibilityRole="alert" style={styles.cookieWriteError}>
            {tc("We could not save your choice. Check your connection and try again.")}
          </Text>
        ) : null}
        <View style={[styles.cookieActions, isDesktop ? null : styles.cookieActionsMobile]}>
          <MotionPressable
            accessibilityRole="button"
            onPress={openCookieSettings}
            pressScale={motion.scale.subtlePress}
            style={[
              styles.cookieSettingsButton,
              isDesktop ? null : styles.cookieSettingsLinkMobile,
            ]}
          >
            <Text
              style={[
                styles.cookieSettingsText,
                isDesktop ? null : styles.cookieSettingsLinkText,
              ]}
            >
              {tc(copy.decline)}
            </Text>
            {isDesktop ? null : <CookieSettingsArrow color={SETTINGS_LINK_COLOR} />}
          </MotionPressable>
          {/* Reject and Accept share one row at equal width. Symmetry between the
              two consent choices is the part regulators look at, and flexBasis:0
              keeps the halves equal however long the labels get. */}
          <View style={[styles.cookieDecisionRow, isDesktop ? styles.cookieDecisionRowDesktop : null]}>
            <MotionPressable
              accessibilityRole="button"
              disabled={submitting}
              onPress={rejectNonEssential}
              pressScale={motion.scale.subtlePress}
              style={[
                styles.cookieSettingsButton,
                isDesktop ? null : styles.cookieDecisionButton,
                submitting ? styles.cookieButtonBusy : null,
              ]}
            >
              <Text
                numberOfLines={1}
                style={[
                  styles.cookieSettingsText,
                  isDesktop ? null : styles.cookieDecisionText,
                ]}
              >
                {tc(copy.rejectNonEssential)}
              </Text>
            </MotionPressable>
            <MotionPressable
              accessibilityRole="button"
              disabled={submitting}
              onPress={acceptCookieBanner}
              pressScale={motion.scale.subtlePress}
              style={[
                styles.cookieAcceptButton,
                isDesktop ? null : styles.cookieAcceptButtonMobile,
                submitting ? styles.cookieButtonBusy : null,
              ]}
            >
              <Text
                numberOfLines={1}
                style={[
                  styles.cookieAcceptText,
                  isDesktop ? null : styles.cookieDecisionText,
                ]}
              >
                {tc(copy.allow)}
              </Text>
            </MotionPressable>
          </View>
        </View>
      </View>
    </View>
  );
}

function createCookieConsentBannerStyles(colors: ThemeColors) {
  return StyleSheet.create({
  cookieBanner: {
    // Intentional legal overlay: always the dark palette card, not the active theme.
    backgroundColor: darkColors.card,
    borderColor: darkColors.border,
    borderTopWidth: 1,
    bottom: 0,
    left: 0,
    position: "absolute",
    right: 0,
    zIndex: 50,
    boxShadow: "0 -8px 32px rgba(0, 0, 0, 0.35)",
  },
  cookieBannerContent: {
    alignItems: "center",
    alignSelf: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 20,
    justifyContent: "space-between",
    maxWidth: 1000,
    width: "100%",
  },
  cookieBannerContentDesktop: {
    paddingHorizontal: 24,
    paddingTop: 24,
  },
  cookieBannerContentMobile: {
    alignItems: "stretch",
    flexDirection: "column",
    // The base style is the desktop row: `flexWrap: "wrap"` +
    // `justifyContent: "space-between"`. Yoga leaves both inert in this column
    // (its height is content-driven, so space-between has no free space to
    // distribute — verified, they are NOT the #1331 gap), but they are
    // desktop-row semantics leaking into the mobile sheet. Pinned explicitly so
    // the layout does not rest on that coincidence.
    flexWrap: "nowrap",
    // Yields height to the CTA stack when the copy overflows the cap.
    flexShrink: 1,
    gap: 12,
    justifyContent: "flex-start",
    paddingHorizontal: 12,
    paddingTop: 16,
  },
  cookieCopyScroll: {
    flexGrow: 0,
    flexShrink: 1,
  },
  cookieCopyScrollContent: {
    flexGrow: 1,
  },
  cookieTextCluster: {
    alignItems: "center",
    flex: 1,
    flexDirection: "row",
    minWidth: 0,
  },
  cookieTextClusterDesktop: {
    gap: 20,
    minWidth: 320,
  },
  cookieTextClusterMobile: {
    alignItems: "flex-start",
    flex: 0,
    gap: 12,
    width: "100%",
  },
  cookieIconWrap: {
    alignItems: "center",
    justifyContent: "center",
    width: 40,
  },
  cookieIconWrapMobile: {
    // No paddingTop: the cluster is `alignItems: "flex-start"`, so a 24pt top
    // pad only pushed the icon away from the title it labels and made the
    // sheet 24pt taller for nothing (#1331).
    width: 28,
  },
  cookieCopy: {
    flex: 1,
    minWidth: 0,
  },
  cookieTitle: {
    color: darkColors.ink,
    fontFamily: typography.family,
    fontSize: 17,
    fontWeight: "700",
    lineHeight: 20,
    marginBottom: 6,
  },
  cookieTitleMobile: {
    fontSize: 15,
    lineHeight: 19,
    marginBottom: 4,
  },
  cookieBody: {
    color: darkColors.muted,
    fontFamily: typography.family,
    fontSize: 17,
    fontWeight: typography.bodyWeight,
    lineHeight: 24,
  },
  cookieBodyMobile: {
    fontSize: 15,
    lineHeight: 19,
  },
  cookiePrivacyLink: {
    color: darkColors.ink,
    fontFamily: typography.family,
    fontWeight: "700",
    textDecorationLine: "underline",
  },
  cookieWriteError: {
    // Dark palette, like the rest of this overlay — the card is forced to
    // darkColors regardless of the active theme.
    color: darkColors.danger,
    fontFamily: typography.family,
    fontSize: 15,
    fontWeight: "600",
    lineHeight: 18,
  },
  cookieButtonBusy: {
    opacity: 0.6,
  },
  cookieActions: {
    alignItems: "center",
    flexDirection: "row",
    gap: 12,
    justifyContent: "flex-end",
  },
  cookieActionsMobile: {
    alignItems: "stretch",
    flexDirection: "column",
    // Never yields height to the copy — the CTAs are the only way out of the
    // overlay, so they are the last thing allowed to shrink (#1331).
    flexShrink: 0,
    gap: 8,
    width: "100%",
  },
  cookieSettingsButton: {
    alignItems: "center",
    backgroundColor: "rgba(255,255,255,0.06)",
    borderColor: "rgba(244, 196, 48, 0.45)",
    borderRadius: radii.chip,
    borderWidth: 1,
    justifyContent: "center",
    minHeight: 48,
    paddingHorizontal: 18,
  },
  // Settings navigates away to /privacy-center, so on mobile it drops the
  // filled-chip treatment and sits on its own row as a quiet link hugging the
  // left edge — it is not a third consent choice.
  cookieSettingsLinkMobile: {
    alignSelf: "flex-start",
    backgroundColor: "transparent",
    borderWidth: 0,
    flexDirection: "row",
    gap: 6,
    minHeight: 0,
    paddingHorizontal: 0,
    paddingVertical: 4,
    width: "auto",
  },
  cookieSettingsLinkText: {
    // Same white as the two decisions below it — the underline and the outbound
    // arrow already mark it as a link, so it does not also need to be dimmed.
    color: SETTINGS_LINK_COLOR,
    textDecorationLine: "underline",
  },
  cookieDecisionRow: {
    flexDirection: "row",
    gap: 8,
    width: "100%",
  },
  cookieDecisionRowDesktop: {
    gap: 12,
    width: "auto",
  },
  // flexBasis 0 + equal grow: both halves stay identical however long either
  // label is, so the decline can never out-size the accept and reintroduce the
  // 360pt clipping this layout already had once. The labels differ per platform
  // ("Reject non-essential"/"Accept all cookies" on web, "Essential only"/"Allow
  // analytics" on native), which is exactly why the widths are computed, not set.
  cookieDecisionButton: {
    flexBasis: 0,
    flexGrow: 1,
    minWidth: 0,
    paddingHorizontal: 8,
    width: "auto",
  },
  cookieDecisionText: {
    fontSize: 15,
    lineHeight: 17,
  },
  cookieSettingsText: {
    color: "rgba(255,255,255,0.92)",
    fontFamily: typography.family,
    fontSize: 15,
    fontWeight: "600",
    lineHeight: 17,
  },
  cookieAcceptButton: {
    alignItems: "center",
    backgroundColor: colors.primary,
    borderRadius: radii.chip,
    justifyContent: "center",
    minHeight: 48,
    minWidth: 168,
    paddingHorizontal: 26,
    boxShadow: "0 4px 18px rgba(0, 204, 153, 0.45)",
  },
  cookieAcceptButtonMobile: {
    flexBasis: 0,
    flexGrow: 1,
    minWidth: 0,
    paddingHorizontal: 8,
    width: "auto",
  },
  cookieAcceptText: {
    color: colors.onPrimary,
    fontFamily: typography.family,
    fontSize: 17,
    fontWeight: "700",
    lineHeight: 19,
  },
});
}
