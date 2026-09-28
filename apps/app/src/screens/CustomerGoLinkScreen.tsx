import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "expo-router";
import {
  CheckCircle as CheckCircleIcon,
  ExternalLink as ExternalLinkIcon,
  Info as InfoIcon,
  Link2 as LinkIcon,
  X as CloseIcon,
} from "@mobile/theme/icons";
import { Text, TextInput } from "@mobile/theme/AppText";
import {
  ActivityIndicator,
  Animated,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import golinkBannerIllustrationImage from "../../assets/golink-banner-illustration.png";
import golinkResultProductImage from "../../assets/golink-result-product-demo.png";
import golinkResultShopBadgeImage from "../../assets/golink-result-shop-badge.png";
import { CustomerDesktopFooterSlot } from "@mobile/components/CustomerDesktopFooterSlot";
import { useToast } from "@mobile/hooks/useToast";
import {
  GoLinkGuidelineFlowIllustration,
  GoLinkGuidelineStepIllustration,
} from "@mobile/components/golink/GoLinkGuidelineIllustrations";
import { useCopy } from "@mobile/i18n/useCopy";
import { useCatalogCountry } from "@mobile/i18n/useCatalogCountry";
import {
  mobileShellLayout,
  webGoLinkFeature,
  webGoLinkModalLayout,
} from "@mobile/design/webDesignParity";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { haptics } from "@mobile/lib/haptics";
import { trackGoLinkPasteResolved } from "@mobile/analytics/events";
import { readClipboardResult } from "@mobile/lib/clipboard";
import {
  getGoLinkSourceHost,
  isValidGoLinkUrl,
  looksLikeGoLinkBrandName,
} from "@mobile/features/golink";
import { type GoLinkOfferLike } from "@mobile/features/golinkResolve";
import {
  openGoLinkTracked,
  useGoLinkResolution,
  type GoLinkResolutionState,
} from "@mobile/features/useGoLinkResolution";
import {
  goLinkConsentWallBrand,
  goLinkFailureRemedy,
} from "@mobile/features/goLinkFailureRemedy";
import { requestLegalAcceptancePrompt } from "@mobile/legal/legalAcceptanceRecheck";
import { ShopRedirectOverlay } from "@mobile/components/ShopRedirectOverlay";
import {
  hasGoLinkProductPreview,
  type GoLinkProductPreview,
} from "@mobile/api/golinkPreview";
import { getMobileEnv } from "@mobile/config/env";
import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
import { buildLoginRedirectWithCallback } from "@mobile/auth/routeGuard";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { resolveMobileSessionIdentity } from "@mobile/auth/session";
import { resolveOfferMediaUrl } from "@mobile/api/mediaUrl";
import { resolvePublicOfferLogo } from "@mobile/api/offerLogo";
import { BRAND_LOGO_IMAGE_WIDTH } from "@mobile/api/optimizedImageUrl";
import { motion } from "@mobile/theme/motion";
import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { radii, shadows, spacing, typography } from "@mobile/theme/tokens";
import { sectionHeaderStyle } from "@mobile/theme/sectionHeader";
import { useCustomerShellVariant } from "@mobile/navigation/CustomerShellProvider";
import { GoLinkSheetV2 } from "@mobile/screens/v2/golink/GoLinkSheetV2";
import { type GoLinkSheetV2ViewModel } from "@mobile/screens/v2/golink/goLinkSheetV2ViewModel";
import { GoLinkResultSheetV2 } from "@mobile/screens/v2/golink/GoLinkResultSheetV2";

const guidelineSteps = [
  {
    step: 1 as const,
    text: "Go to marketplace to look for the products you want, and tap “Share” to copy the link.",
  },
  {
    step: 2 as const,
    text: "Come back to GoGoCash, click “Paste and Go”, and check your receivable cashback.",
  },
  {
    step: 3 as const,
    text: "Tap “Shop Now” to go directly to the shop in the marketplace, then wait for your cashback to be approved.",
  },
] as const;

// Fixtures-mode Shop Now target (design parity). Backend mode opens the real
// per-user tracking link for the matched merchant instead.
const goLinkShopNowRoute = "/shop/brand-orbit-airways-1003?golinkContinue=1";

type GoLinkPresentation = "route" | "homeSheet";

type DismissableOverlayMotionOptions = {
  enterTranslateY?: number;
  exitTranslateY?: number;
  onDismiss: () => void;
};

function useDismissableOverlayMotion({
  enterTranslateY = 24,
  exitTranslateY = 24,
  onDismiss,
}: DismissableOverlayMotionOptions) {
  // Wave B (B5): reduce-motion gate for the sheet/popover/overlay motion. When the platform
  // "reduce motion" flag is on, every enter/exit Animated.timing collapses to a 0ms duration so
  // overlays appear/dismiss instantly with the SAME end state (opacity 1/0, translateY 0/exit). The
  // exit's `finished` callback still fires (a 0ms timing completes), so onDismiss is unaffected.
  const reduced = useReducedMotion();
  const isClosingRef = useRef(false);
  const [isClosing, setIsClosing] = useState(false);
  const overlayOpacity = useMemo(() => new Animated.Value(0), []);
  const contentTranslateY = useMemo(() => new Animated.Value(enterTranslateY), [enterTranslateY]);

  useEffect(() => {
    Animated.parallel([
      Animated.timing(overlayOpacity, {
        duration: reduced ? 0 : motion.duration.base,
        easing: motion.easing.out,
        toValue: 1,
        useNativeDriver: motion.useNativeDriver,
      }),
      Animated.timing(contentTranslateY, {
        duration: reduced ? 0 : motion.duration.emphasis,
        easing: motion.easing.out,
        toValue: 0,
        useNativeDriver: motion.useNativeDriver,
      }),
    ]).start();

    return () => {
      overlayOpacity.stopAnimation();
      contentTranslateY.stopAnimation();
    };
  }, [contentTranslateY, overlayOpacity, reduced]);

  const runExitAnimation = useCallback(
    (afterDismiss?: () => void) => {
      if (isClosingRef.current) {
        return;
      }

      isClosingRef.current = true;
      setIsClosing(true);
      overlayOpacity.stopAnimation();
      contentTranslateY.stopAnimation();

      Animated.parallel([
        Animated.timing(overlayOpacity, {
          duration: reduced ? 0 : motion.duration.fast,
          easing: motion.easing.in,
          toValue: 0,
          useNativeDriver: motion.useNativeDriver,
        }),
        Animated.timing(contentTranslateY, {
          duration: reduced ? 0 : motion.duration.base,
          easing: motion.easing.in,
          toValue: exitTranslateY,
          useNativeDriver: motion.useNativeDriver,
        }),
      ]).start(({ finished }) => {
        if (finished) {
          (afterDismiss ?? onDismiss)();
        }
      });
    },
    [contentTranslateY, exitTranslateY, onDismiss, overlayOpacity, reduced]
  );

  return {
    contentTranslateY,
    isClosing,
    overlayOpacity,
    runExitAnimation,
  };
}

export function CustomerGoLinkScreen({
  onClose,
  presentation = "route",
}: {
  onClose?: () => void;
  presentation?: GoLinkPresentation;
}) {
  const styles = useThemedStyles(createGoLinkScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { width } = useWindowDimensions();
  // v2 (Gojek-pattern) presentation. The hook already answers "legacy" on
  // desktop widths and outside a CustomerShellProvider.
  const shellVariant = useCustomerShellVariant();
  const isDesktop = width >= mobileShellLayout.desktopBreakpoint;
  const isHomeSheet = presentation === "homeSheet";
  const [goLinkInput, setGoLinkInput] = useState("");
  const [goLinkError, setGoLinkError] = useState("");
  // #1413 — the link field is display-only now, so it never takes focus and
  // the brand-green focus ring has nothing left to react to. Kept as a constant
  // rather than deleted so `styles.inputShellFocused` and its parity test keep
  // a single referenced owner if the field ever becomes editable again.
  const isInputFocused = false;
  const [goLinkResultOpen, setGoLinkResultOpen] = useState(false);
  const [goLinkResultHref, setGoLinkResultHref] = useState("");
  const [guidelineOpen, setGuidelineOpen] = useState(false);
  // #1390 — the offer whose click-out hit a 428 Terms gate, or null. Holding the
  // offer rather than a boolean is what lets the wall name the merchant; the
  // result dialog has already been torn down by the time the mint answers.
  const [consentWallOffer, setConsentWallOffer] = useState<GoLinkOfferLike | null>(
    null,
  );
  // Live merchant resolution for the pasted link (backend mode only): fixtures
  // mode keeps the design-parity demo product + fixture Shop Now route. The
  // hook is shared with the home hero card so every dialog caller resolves.
  const env = getMobileEnv();
  const { show: showToast } = useToast();
  const region = useCatalogCountry();
  const { isAuthed } = useAuthGuardSession();
  const session = useMobileSessionSnapshot();
  const snapshotIdentity = resolveMobileSessionIdentity(session);
  const formOwnerRef = useRef(snapshotIdentity);
  if (!formOwnerRef.current && snapshotIdentity) {
    formOwnerRef.current = snapshotIdentity;
  }
  const {
    live: liveGoLink,
    match: goLinkMatch,
    productPreview: goLinkProductPreview,
  } = useGoLinkResolution(goLinkResultOpen, goLinkResultHref);

  const openGoLinkTrackedUrl = async (
    offer: GoLinkOfferLike,
    pastedUrl: string,
  ) => {
    const requestIdentity = formOwnerRef.current;
    if (!requestIdentity) {
      return;
    }
    const outcome = await openGoLinkTracked(offer, pastedUrl, {
      apiUrl: env.apiUrl,
      // #1410 — the click-boundary coverage guard is Shopee TH scoped; without
      // the member's region it would over-block other regions.
      region,
      requestIdentity,
      // #1410 — the preview's redirect walk already resolved a pasted short link
      // to the real product on this same paste. Hand that to the mint so the
      // member lands on the product rather than the store root.
      resolvedUrl: goLinkProductPreview?.resolvedUrl ?? null,
      productTitle: goLinkProductPreview?.title ?? null,
      userId: requestIdentity.accountId,
    });
    // #1390 — this used to exclude `terms_required` from the toast on the
    // grounds that "the re-acceptance notice is already on screen saying the
    // actionable thing". It is not, for the member who tapped "Not now":
    // `LegalReacceptanceGate` short-circuits on the dismissal, so the exclusion
    // turned the one recoverable failure into the only silent one. The consent
    // wall now carries that sentence itself.
    const remedy = goLinkFailureRemedy(outcome);
    if (remedy === "consent") {
      setConsentWallOffer(offer);
      return;
    }
    if (remedy === "coverage") {
      // #1410 — not retryable: the offer cannot preserve this product, so
      // "try again" would be false. Same explanation as the result dialog.
      showToast(tc("Cashback isn't available for this shop's products yet."), {
        durationMs: motion.duration.toastLong,
      });
      return;
    }
    if (remedy === "notice") {
      showToast(
        tc("Cashback tracking could not be activated. Please try again."),
        { durationMs: motion.duration.toastLong },
      );
    }
  };

  /**
   * #1390 — the member tapped "Review Terms now" on the consent wall.
   *
   * Mirrors `reviewTermsForFailedRedirect` in `CustomerShopDetailScreen`,
   * including the ordering that matters: ask the gate to present FIRST and only
   * tear the wall down once a gate has taken the request. Tearing down first
   * cannot tell "the Terms are on their way" from "nothing is listening", and
   * would remove the only thing on screen explaining the block — rebuilding the
   * dead end one layer down.
   */
  const reviewTermsForConsentWall = () => {
    if (requestLegalAcceptancePrompt() === 0) {
      showToast(
        tc("We could not open the Terms right now. Please try again in a moment."),
        { durationMs: motion.duration.toastLong },
      );
      return;
    }
    setConsentWallOffer(null);
  };
  const dismissGoLink = useCallback(() => {
    if (onClose) {
      onClose();
      return;
    }

    router.replace("/");
  }, [onClose, router]);
  const {
    contentTranslateY: sheetTranslateY,
    isClosing,
    overlayOpacity: backdropOpacity,
    runExitAnimation,
  } = useDismissableOverlayMotion({
    enterTranslateY: 32,
    exitTranslateY: 40,
    onDismiss: dismissGoLink,
});
  /*
   * #1413 — the link comes from the CLIPBOARD, not from typing.
   *
   * This used to read `goLinkInput`, which only `onChangeText` populated, so
   * the member had to paste into the field themselves — which meant the field
   * had to stay editable, which raised a keyboard that covers this sheet and
   * cannot be dismissed. Reading the clipboard here is what lets the field
   * become display-only, removing the trap rather than adding an escape from
   * it.
   *
   * 2026-09-03 — two corrections from a member report:
   *
   * 1. The `?? goLinkInput` fallback is gone. It was justified as preserving
   *    "the OS paste menu on web", but that path cannot exist: the field is
   *    `editable={false}` (readOnly under react-native-web) and has no
   *    `onChangeText`, so nothing the member does can populate that state. All
   *    it could still hold was the PREVIOUS successful paste — so a failed read
   *    silently re-minted a tracking link for the last merchant. On a money
   *    path, re-submitting a stale link is worse than reporting the failure.
   *
   * 2. A blocked clipboard no longer reads as an empty one. `readClipboardResult`
   *    reports why, so the member is not told to "paste a link first" after
   *    doing exactly that.
   */
  const handlePasteAndGo = async () => {
    const clipboard = await readClipboardResult();
    const nextGoLinkInput = (clipboard.text ?? "").trim();

    setGoLinkResultOpen(false);
    setGoLinkError("");

    if (!nextGoLinkInput) {
      setGoLinkError(
        clipboard.status === "unavailable"
          ? webGoLinkFeature.clipboardBlockedError
          : webGoLinkFeature.emptyError,
      );
      return;
    }

    setGoLinkInput(nextGoLinkInput);

    if (!isValidGoLinkUrl(nextGoLinkInput)) {
      trackGoLinkPasteResolved({ status: "invalid_url" });
      setGoLinkError(
        looksLikeGoLinkBrandName(nextGoLinkInput)
          ? webGoLinkFeature.brandNameError
          : webGoLinkFeature.invalidUrlError,
      );
      return;
    }

    setGoLinkResultHref(nextGoLinkInput);
    setGoLinkResultOpen(true);
  };

  /*
   * The handlers and overlays both presentations share. Each body is the one
   * the legacy JSX used inline, moved here unchanged so the Shop Now money
   * path, the guide and the consent wall exist exactly once in this screen.
   */
  const openGoLinkGuide = () => {
    haptics.impact();
    setGuidelineOpen(true);
  };
  const closeGoLinkResult = () => {
    setGoLinkResultOpen(false);
    setGoLinkResultHref("");
  };
  const shopNowFromGoLinkResult = () => {
    const pastedUrl = goLinkResultHref;
    const offer = goLinkMatch.offer;
    setGoLinkResultOpen(false);
    setGoLinkResultHref("");
    if (!liveGoLink) {
      router.push(goLinkShopNowRoute);
      return;
    }
    if (!offer) {
      return;
    }
    if (!isAuthed) {
      router.push(buildLoginRedirectWithCallback("/golink") as never);
      return;
    }
    void openGoLinkTrackedUrl(offer, pastedUrl);
  };
  const guidelineOverlay = guidelineOpen ? <GoLinkGuidelineDialog onClose={() => setGuidelineOpen(false)} /> : null;
  /*
    #1390 — the same wall Shop Detail shows for a 428, mounted here because
    GoGoLink had none. No `onRetry`: #1359 established that a consent gate
    reproduces identically on retry, so the only control that can help is
    the one that re-opens the Terms.
  */
  const consentWallOverlay = consentWallOffer ? (
    <ShopRedirectOverlay
      brand={goLinkConsentWallBrand(consentWallOffer)}
      failed
      failureKind="consent"
      logoUri={resolvePublicOfferLogo(consentWallOffer)}
      onCancel={() => setConsentWallOffer(null)}
      onReviewTerms={reviewTermsForConsentWall}
    />
  ) : null;

  // v2 (Gojek-pattern) sheet: presentation only. It receives the screen's
  // existing state, handlers and overlays; every hook above runs for both
  // presentations, and desktop plus the home-hosted sheet stay legacy.
  if (shellVariant === "v2" && !isDesktop && !isHomeSheet) {
    const vm: GoLinkSheetV2ViewModel = {
      pastedText: goLinkInput,
      errorKey: goLinkError,
      onPasteAndGo: handlePasteAndGo,
      onOpenGuide: openGoLinkGuide,
      onClose: () => runExitAnimation(),
      isClosing,
      backdropOpacity,
      sheetTranslateY,
      overlays: (
        <>
          {guidelineOverlay}
          {goLinkResultOpen && goLinkResultHref ? (
            <GoLinkResultSheetV2
              apiUrl={env.apiUrl}
              formatCashbackLabel={goLinkCashbackLabel}
              href={goLinkResultHref}
              live={liveGoLink}
              match={goLinkMatch}
              onClose={closeGoLinkResult}
              onShopNow={shopNowFromGoLinkResult}
              productPreview={goLinkProductPreview}
              TermsPanel={GoLinkTermsPanel}
            />
          ) : null}
          {consentWallOverlay}
        </>
      ),
    };
    return <GoLinkSheetV2 vm={vm} />;
  }

  return (
    <View
      style={[
        styles.viewport,
        isHomeSheet && styles.homeSheetViewport,
        { pointerEvents: isClosing ? "none" : "auto" },
      ]}
    >
      <Animated.View
        style={[styles.scrim, { opacity: backdropOpacity, pointerEvents: "none" }]}
      />
      <Pressable
        accessibilityLabel={tc("Close GoGoLink backdrop")}
        accessibilityRole="button"
        onPress={() => runExitAnimation()}
        style={styles.scrimHitArea}
      />
      <View style={[styles.phoneFrame, isDesktop && styles.desktopPhoneFrame]}>
        <View
          style={[
            styles.page,
            isDesktop && styles.desktopPage,
            { paddingTop: Math.max(spacing.sm, insets.top + spacing.sm) },
          ]}
        >
          <Animated.View
            style={[
              styles.sheetChrome,
              isDesktop && styles.desktopSheetChrome,
              { transform: [{ translateY: sheetTranslateY }] },
            ]}
          >
            <View style={styles.sheetToolbar}>
              <View style={styles.toolbarSide} />
              <View style={styles.handle} />
              <View style={styles.toolbarSide}>
                <MotionPressable
                  accessibilityLabel={tc("Close GoGoLink")}
                  accessibilityRole="button"
                  onPress={() => runExitAnimation()}
                  pressScale={motion.scale.subtlePress}
                  style={styles.closeButton}
                >
                  <CloseIcon color={colors.ink} size={24} strokeWidth={typography.iconStrokeWidth} />
                </MotionPressable>
              </View>
            </View>

            <ScrollView
              contentContainerStyle={styles.sheetScrollerContent}
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
              style={styles.sheetScroller}
            >
              <View style={styles.modalHeroCard}>
                <View style={[styles.modalHeroBackdrop, { pointerEvents: "none" }]} />
                <MotionPressable
                  accessibilityLabel={tc("GoGoLink information")}
                  accessibilityRole="button"
                  onPress={openGoLinkGuide}
                  pressScale={motion.scale.subtlePress}
                  style={styles.infoButton}
                >
                  <InfoIcon
                    color={colors.accentSoft}
                    size={18}
                    strokeWidth={typography.iconStrokeWidth}
                  />
                </MotionPressable>

                <View style={[styles.heroContent, isDesktop && styles.desktopHeroContent]}>
                  <View style={styles.modalIllustrationWrap}>
                    <Image
                      alt={tc("GoGoLink cashback link illustration")}
                      accessibilityIgnoresInvertColors
                      resizeMode="contain"
                      source={golinkBannerIllustrationImage}
                      style={styles.illustration}
                    />
                  </View>

                  <View style={styles.formArea}>
                    <Text numberOfLines={3} style={styles.title}>
                      {tc(webGoLinkFeature.title)}
                    </Text>
                    {/*
                      2026-09-03 — tapping the field runs Paste and Go. See the
                      same change on DesktopGoLinkBanner: the field is read-only
                      by design (#1413), but nothing was listening to the shell
                      either, so the member reported a dead zone under copy that
                      tells them to paste here. Kept read-only deliberately —
                      editable is what raised the undismissable keyboard.
                    */}
                    <MotionPressable
                      accessibilityHint={tc("Tap to paste your copied link")}
                      accessibilityLabel={tc(webGoLinkFeature.ctaLabel)}
                      accessibilityRole="button"
                      onPress={handlePasteAndGo}
                      pressScale={motion.scale.subtlePress}
                      style={[
                        styles.inputShell,
                        isInputFocused ? styles.inputShellFocused : null,
                        // Error border is applied last so it wins when a field is both focused and errored.
                        Boolean(goLinkError) && styles.inputShellError,
                      ]}
                    >
                      <LinkIcon
                        color={colors.primaryDark}
                        size={18}
                        strokeWidth={typography.iconStrokeWidth}
                      />
                      <TextInput
                        accessibilityLabel={tc(webGoLinkFeature.inputLabel)}
                        autoCapitalize="none"
                        autoCorrect={false}
                        /*
                          #1413 — display-only. Nobody types a product URL by
                          hand; it always arrives via Paste and Go. Editable, it
                          raised a keyboard that covered this sheet with no Done
                          key, no tap-outside dismiss and no swipe-down — the
                          member's only way out was leaving the tab.
                        */
                        // Read-only is a real state, not a styling choice — say so to
                        // assistive tech instead of announcing an editable field that
                        // silently refuses input. The wrapper above carries the action.
                        accessibilityState={{ disabled: true }}
                        editable={false}
                        inputMode="url"
                        placeholder={tc(webGoLinkFeature.inputPlaceholder)}
                        placeholderTextColor={colors.placeholder}
                        returnKeyType="go"
                        style={styles.input}
                        value={goLinkInput}
                      />
                    </MotionPressable>
                    {goLinkError ? <Text style={styles.errorText}>{tc(goLinkError)}</Text> : null}
                    <MotionPressable
                      accessibilityRole="button"
                      onPress={handlePasteAndGo}
                      style={styles.primaryAction}
                    >
                      <Text style={styles.primaryActionText}>{tc(webGoLinkFeature.ctaLabel)}</Text>
                    </MotionPressable>
                  </View>
                </View>
              </View>

              <View style={[styles.card, styles.offscreenGuideCard]}>
                <Text style={styles.sectionTitle}>{tc("How it works")}</Text>
                {guidelineSteps.map((step, index) => (
                  <View key={step.text} style={styles.stepRow}>
                    <View style={styles.stepBadge}>
                      <Text style={styles.stepBadgeText}>{index + 1}</Text>
                    </View>
                    <Text style={styles.stepText}>{tc(step.text)}</Text>
                  </View>
                ))}
                {/*
                 * #1873 — the reorder trap, stated where the member is about
                 * to leave for the shop.
                 *
                 * The steps above describe a single successful journey, which
                 * reads as "set this up once". It is per-visit: a member who
                 * clicks through once and then reorders inside the shop's own
                 * app generates no tracked session, so the network never posts
                 * a conversion and a later missing-order claim has no click to
                 * match against. Saying "this visit only" here is what stops
                 * the wrong mental model forming in the first place.
                 *
                 * Static literal, never interpolated: `tc()` resolves Thai by
                 * looking the ENGLISH text up in the catalogue, so a template
                 * literal could never match a key.
                 */}
                <Text style={styles.stepText}>
                  {tc(
                    "This link tracks cashback for this visit only. Start from GoGoCash again every time you shop.",
                  )}
                </Text>
              </View>
              <CustomerDesktopFooterSlot style={styles.desktopFooter} />
            </ScrollView>
          </Animated.View>
        </View>
      </View>
      {guidelineOverlay}
      {goLinkResultOpen && goLinkResultHref ? (
        <GoLinkResultDialog
          href={goLinkResultHref}
          live={liveGoLink}
          match={goLinkMatch}
          onClose={closeGoLinkResult}
          onShopNow={shopNowFromGoLinkResult}
          productPreview={goLinkProductPreview}
        />
      ) : null}
      {consentWallOverlay}
    </View>
  );
}

export function GoLinkGuidelineDialog({ onClose }: { onClose: () => void }) {
  const styles = useThemedStyles(createGoLinkScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  const { contentTranslateY, isClosing, overlayOpacity, runExitAnimation } =
    useDismissableOverlayMotion({ onDismiss: onClose });

  return (
    <View
      accessibilityLabel={tc("Easy to earn cashback by GoGoLink")}
      accessibilityViewIsModal
      style={[styles.guidelineOverlay, { pointerEvents: isClosing ? "none" : "auto" }]}
    >
      <Animated.View
        style={[styles.guidelineBackdrop, { opacity: overlayOpacity, pointerEvents: "none" }]}
      />
      <Pressable
        accessibilityLabel={tc("Close GoLink guide backdrop")}
        accessibilityRole="button"
        onPress={() => runExitAnimation()}
        style={styles.overlayHitArea}
      />
      <Animated.View
        style={[
          styles.guidelineDialog,
          { opacity: overlayOpacity, transform: [{ translateY: contentTranslateY }] },
        ]}
      >
        <MotionPressable
          accessibilityLabel={tc("Close GoLink guide")}
          accessibilityRole="button"
          hitSlop={8}
          onPress={() => runExitAnimation()}
          pressScale={motion.scale.subtlePress}
          style={styles.guidelineCloseButton}
        >
          <CloseIcon color={colors.ink} size={22} strokeWidth={typography.iconStrokeWidth} />
        </MotionPressable>

        <View style={styles.guidelineFlowWrap}>
          <GoLinkGuidelineFlowIllustration />
        </View>

        <View style={styles.guidelineCopyBlock}>
          <Text style={styles.guidelineTitle}>{tc("Easy to earn cashback by GoGoLink")}</Text>
          <Text style={styles.guidelineSubtitle}>
            {tc("Follow these 3 steps to shop and earn with GoGoCash")}
          </Text>
        </View>

        <View style={styles.guidelineStepList}>
          {guidelineSteps.map((step, index) => (
            <View
              key={step.text}
              style={[styles.guidelineStepRow, index === 1 && styles.guidelineMiddleStepRow]}
            >
              <View style={styles.guidelineStepThumb}>
                <GoLinkGuidelineStepIllustration step={step.step} />
              </View>
              <Text style={styles.guidelineStepText}>{tc(step.text)}</Text>
            </View>
          ))}
        </View>
      </Animated.View>
    </View>
  );
}

function goLinkCashbackLabel(offer: GoLinkOfferLike): string {
  const value =
    typeof offer.commission_store === "number"
      ? String(offer.commission_store)
      : offer.commission_store?.trim();
  if (!value) {
    return "0%";
  }
  return value.endsWith("%") ? value : `${value}%`;
}

export function GoLinkResultDialog({
  href,
  live,
  match,
  onClose,
  onShopNow,
  productPreview,
}: {
  href: string;
  /**
   * REQUIRED on purpose: every caller must wire useGoLinkResolution. When
   * these were optional, the home hero card silently fell back to the demo
   * product in backend mode.
   */
  live: boolean;
  match: GoLinkResolutionState;
  onClose: () => void;
  onShopNow: () => void;
  /** Live OG fields from POST /golink/preview — empty when unavailable. */
  productPreview: GoLinkProductPreview;
}) {
  const styles = useThemedStyles(createGoLinkScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  const sourceHost = getGoLinkSourceHost(productPreview.resolvedUrl || href);
  const matchedOffer = live && match.status === "matched" ? match.offer : null;
  const merchantLogoUri = matchedOffer
    ? resolveOfferMediaUrl(resolvePublicOfferLogo(matchedOffer), getMobileEnv().apiUrl, {
        width: BRAND_LOGO_IMAGE_WIDTH,
      })
    : undefined;
  const showProductPreview = Boolean(matchedOffer && hasGoLinkProductPreview(productPreview));
  const productTitle =
    (showProductPreview && productPreview.title?.trim()) ||
    matchedOffer?.offer_name_display?.trim() ||
    matchedOffer?.offer_name ||
    "";
  const productImageUri =
    showProductPreview && productPreview.imageUrl?.trim()
      ? productPreview.imageUrl.trim()
      : undefined;
  const productPriceLabel =
    showProductPreview && productPreview.price?.trim() ? productPreview.price.trim() : null;
  const showShopActions = !live || matchedOffer !== null;
  const [termsPanelOpen, setTermsPanelOpen] = useState(false);
  /*
   * #1411 — the success strip's cross was `onPress={() => undefined}`: a
   * control that looked like a close button and did nothing, so tapping it read
   * as the app being unresponsive. Local to this dialog on purpose — the parent
   * mounts it conditionally, so the flag resets on every open for free.
   */
  const [successBarDismissed, setSuccessBarDismissed] = useState(false);
  const { contentTranslateY, isClosing, overlayOpacity, runExitAnimation } =
    useDismissableOverlayMotion({ onDismiss: onClose });

  return (
    <View
      accessibilityLabel={tc("GoGoLink link preview")}
      accessibilityViewIsModal
      style={[styles.resultOverlay, { pointerEvents: isClosing ? "none" : "auto" }]}
    >
      <Animated.View
        style={[styles.resultBackdrop, { opacity: overlayOpacity, pointerEvents: "none" }]}
      />
      <Pressable
        accessibilityLabel={tc("Close link preview backdrop")}
        accessibilityRole="button"
        onPress={() => runExitAnimation()}
        style={styles.overlayHitArea}
      />
      <Animated.View
        style={[
          styles.resultDialog,
          { opacity: overlayOpacity, transform: [{ translateY: contentTranslateY }] },
        ]}
      >
        <MotionPressable
          accessibilityLabel={tc("Close link preview")}
          accessibilityRole="button"
          hitSlop={8}
          onPress={() => runExitAnimation()}
          pressScale={motion.scale.subtlePress}
          style={styles.resultCloseButton}
        >
          <CloseIcon color={colors.ink} size={22} strokeWidth={typography.iconStrokeWidth} />
        </MotionPressable>

        {termsPanelOpen ? (
          <GoLinkTermsPanel onBack={() => setTermsPanelOpen(false)} />
        ) : (
          <ScrollView
            contentContainerStyle={styles.resultScrollerContent}
            showsVerticalScrollIndicator={false}
          >
            {live && match.status === "loading" ? (
              <View style={styles.resultResolvingWrap}>
                <ActivityIndicator color={colors.primary} size="large" />
                <Text style={styles.resultHost}>{tc("Checking store…")}</Text>
              </View>
            ) : null}
            {live && match.status === "unmatched" ? (
              <View style={styles.resultResolvingWrap}>
                <Text style={styles.resultTitle}>
                  {tc("This store isn't supported by GoGoLink yet.")}
                </Text>
                {sourceHost ? (
                  <Text numberOfLines={1} style={styles.resultHost}>
                    {tc("Link from")} {sourceHost}
                  </Text>
                ) : null}
              </View>
            ) : null}
            {/*
              #1410 — deliberately NOT the "store isn't supported" copy above.
              Shopee is supported and promoted elsewhere in the app, so telling
              the member otherwise would answer a real problem with a false
              explanation. This says what is actually true: cashback cannot be
              tracked for THIS shop's products, and no rate is advertised.
            */}
            {live && match.status === "product_not_covered" ? (
              <View style={styles.resultResolvingWrap}>
                <Text style={styles.resultTitle}>
                  {tc("Cashback isn't available for this shop's products yet.")}
                </Text>
                <Text style={styles.resultHost}>
                  {tc(
                    "You can still buy it — you just won't earn cashback on this link.",
                  )}
                </Text>
                {sourceHost ? (
                  <Text numberOfLines={1} style={styles.resultHost}>
                    {tc("Link from")} {sourceHost}
                  </Text>
                ) : null}
              </View>
            ) : null}
            {/*
              #1410 — the Xtra coverage lookup FAILED, which is not the same
              fact as "no coverage": the shop may be covered and the request
              hit a blip. The verdict copy above is non-retryable, so showing
              it here would refuse a covered shop with a false explanation.
            */}
            {live && match.status === "coverage_check_failed" ? (
              <View style={styles.resultResolvingWrap}>
                <Text style={styles.resultTitle}>
                  {tc("We couldn't check cashback for this link.")}
                </Text>
                <Text style={styles.resultHost}>
                  {tc("Please close this and try again in a moment.")}
                </Text>
                {sourceHost ? (
                  <Text numberOfLines={1} style={styles.resultHost}>
                    {tc("Link from")} {sourceHost}
                  </Text>
                ) : null}
              </View>
            ) : null}
            {/*
              #1410 — a redirect-only share link whose destination the preview
              walk could not resolve. It may be a product needing Xtra coverage,
              so no offer and no rate: advertising one for an unknown
              destination is the mis-sell the coverage gate exists to stop, and
              the "store isn't supported" copy would be false for a Shopee link.
            */}
            {live && match.status === "link_unresolved" ? (
              <View style={styles.resultResolvingWrap}>
                <Text style={styles.resultTitle}>
                  {tc("We couldn't check where this link leads.")}
                </Text>
                <Text style={styles.resultHost}>
                  {tc(
                    "Copy the link again and retry. Cashback can't be tracked without the destination.",
                  )}
                </Text>
                {sourceHost ? (
                  <Text numberOfLines={1} style={styles.resultHost}>
                    {tc("Link from")} {sourceHost}
                  </Text>
                ) : null}
              </View>
            ) : null}
            {matchedOffer ? (
              <>
                <View style={styles.resultProductWrap}>
                  {productImageUri ? (
                    <Image
                      alt={productTitle}
                      accessibilityIgnoresInvertColors
                      resizeMode="cover"
                      source={{ uri: productImageUri }}
                      style={styles.resultProductImage}
                    />
                  ) : merchantLogoUri ? (
                    <Image
                      alt={matchedOffer.offer_name_display ?? matchedOffer.offer_name ?? ""}
                      accessibilityIgnoresInvertColors
                      resizeMode="contain"
                      source={{ uri: merchantLogoUri }}
                      style={styles.resultMerchantLogo}
                    />
                  ) : null}
                  {productImageUri && merchantLogoUri ? (
                    <Image
                      alt={matchedOffer.offer_name_display ?? matchedOffer.offer_name ?? ""}
                      accessibilityIgnoresInvertColors
                      resizeMode="contain"
                      source={{ uri: merchantLogoUri }}
                      style={styles.resultShopBadge}
                    />
                  ) : null}
                </View>
                <View style={styles.resultDetails}>
                  <Text style={styles.resultTitle}>{productTitle}</Text>
                  {sourceHost ? (
                    <Text numberOfLines={1} style={styles.resultHost}>
                      {tc("Link from")} {sourceHost}
                    </Text>
                  ) : null}
                  <Text numberOfLines={1} style={styles.resultHost}>
                    {href}
                  </Text>
                  {productPriceLabel ? (
                    <View style={styles.resultPriceRow}>
                      <Text style={styles.resultPriceAmount}>{productPriceLabel}</Text>
                    </View>
                  ) : null}
                </View>
              </>
            ) : null}
            {!live ? (
              <>
                <View style={styles.resultProductWrap}>
                  <Image
                    alt={tc("Example product image for illustration")}
                    accessibilityIgnoresInvertColors
                    resizeMode="cover"
                    source={golinkResultProductImage}
                    style={styles.resultProductImage}
                  />
                  <Image
                    alt={tc("Example marketplace badge")}
                    accessibilityIgnoresInvertColors
                    resizeMode="contain"
                    source={golinkResultShopBadgeImage}
                    style={styles.resultShopBadge}
                  />
                </View>

                <View style={styles.resultDetails}>
                  <Text style={styles.resultTitle}>
                    LA GLACE Pads ลากลาส โทนเนอร์แพด 160ml (Acne Care/Moisturizing/Skin
                    Barrier/Vit C)
                  </Text>
                  {sourceHost ? (
                    <Text numberOfLines={1} style={styles.resultHost}>
                      {tc("Link from")} {sourceHost}
                    </Text>
                  ) : null}
                  <View style={styles.resultPriceRow}>
                    <Text style={styles.resultPriceAmount}>290</Text>
                    <Text style={styles.resultPriceCurrency}>THB</Text>
                  </View>
                </View>
              </>
            ) : null}

            {showShopActions ? (
            <View style={styles.resultCashbackBox}>
              <View style={styles.resultCashbackLine}>
                {matchedOffer ? (
                  <>
                    <Text style={styles.resultCashbackText}>{tc("Earn cashback")}</Text>
                    <Text style={styles.resultCashbackText}>{tc("up to")}</Text>
                    <Text style={styles.resultCashbackText}>
                      {goLinkCashbackLabel(matchedOffer)}
                    </Text>
                  </>
                ) : (
                  <>
                    <Text style={styles.resultCashbackText}>{tc("Earn cashback")}</Text>
                    <Text style={styles.resultCashbackText}>
                      {webGoLinkFeature.demoCashbackAmount}
                    </Text>
                    <Text style={styles.resultCashbackText}>THB</Text>
                    <Text style={styles.resultCashbackText}>
                      {webGoLinkFeature.demoCashbackPercent}
                    </Text>
                  </>
                )}
              </View>
              <MotionPressable
                accessibilityRole="button"
                onPress={() => {
                  haptics.impact();
                  setTermsPanelOpen(true);
                }}
                pressScale={motion.scale.subtlePress}
                style={styles.resultTermsButton}
              >
                <View style={styles.resultTermsLabel}>
                  <InfoIcon
                    color={colors.primaryDark}
                    size={16}
                    strokeWidth={typography.iconStrokeWidth}
                  />
                  <Text numberOfLines={2} style={styles.resultTermsText}>
                    {tc("Check exclusions and T&Cs")}
                  </Text>
                </View>
                <ExternalLinkIcon
                  color={colors.primaryDark}
                  size={16}
                  strokeWidth={typography.iconStrokeWidth}
                />
              </MotionPressable>
            </View>
            ) : null}

            {showShopActions ? (
              <Text style={styles.resultDisclaimer}>
                {tc(
                  matchedOffer
                    ? "Cashback rate shown is the store's current maximum. Final approval depends on the store and offer terms."
                    : "Product image, price, and cashback shown here are examples only. Actual rewards depend on the shop and offer terms."
                )}
              </Text>
            ) : null}

            {showShopActions ? (
              <>
                {successBarDismissed ? null : (
                <View style={styles.successBar}>
                  <CheckCircleIcon
                    color={colors.primary}
                    size={18}
                    strokeWidth={typography.iconStrokeWidth}
                  />
                  <Text style={styles.successText}>{tc("Link pasted successfully!")}</Text>
                  <MotionPressable
                    accessibilityLabel={tc("Dismiss success message")}
                    accessibilityRole="button"
                    hitSlop={10}
                    onPress={() => setSuccessBarDismissed(true)}
                    pressScale={motion.scale.subtlePress}
                    style={styles.successDismissButton}
                  >
                    <CloseIcon color="rgba(255, 255, 255, 0.85)" size={16} />
                  </MotionPressable>
                </View>
                )}

                <MotionPressable
                  accessibilityRole="button"
                  onPress={() => runExitAnimation(onShopNow)}
                  pressScale={motion.scale.press}
                  style={styles.shopNowButton}
                >
                  <Text style={styles.shopNowText}>{tc("Shop Now")}</Text>
                </MotionPressable>
              </>
            ) : null}
          </ScrollView>
        )}
      </Animated.View>
    </View>
  );
}

function GoLinkTermsPanel({ onBack }: { onBack: () => void }) {
  const styles = useThemedStyles(createGoLinkScreenStyles);
  const tc = useCopy();
  const terms = [
    {
      title: "Exclusions",
      body: "Some brands, categories, or payment types may be excluded from cashback. Promo codes from other sites and certain fulfilment paths may also disqualify a purchase.",
    },
    {
      title: "Refunds, Cancellations, & no-shows",
      body: "If your order is refunded, cancelled, or not completed, related cashback may be voided or adjusted according to the store and GoGoCash rules.",
    },
    {
      title: "Tracking Disclaimers",
      body: "Cashback tracking depends on the store confirming your purchase. It can take time to appear, and some sessions may not track if cookies are blocked or checkout was interrupted.",
    },
    {
      title: "Other terms and conditions",
      body: "Offer amounts, eligibility, and rules can change. Always review the store page and any campaign terms before you pay.",
    },
  ];

  return (
    <ScrollView
      contentContainerStyle={styles.termsScrollerContent}
      showsVerticalScrollIndicator={false}
    >
      <View style={styles.termsHeader}>
        <MotionPressable
          accessibilityLabel={tc("Back to link preview")}
          accessibilityRole="button"
          onPress={onBack}
          pressScale={motion.scale.subtlePress}
          style={styles.termsBackButton}
        >
          <Text style={styles.termsBackText}>‹</Text>
        </MotionPressable>
        <Text style={styles.termsTitle}>{tc("Terms and Exclusions")}</Text>
      </View>

      <View style={styles.termsList}>
        {terms.map((term, index) => (
          <View key={term.title} style={styles.termsItem}>
            <View style={styles.termsItemHeader}>
              <View style={styles.termsHelpDot}>
                <Text style={styles.termsHelpText}>?</Text>
              </View>
              <Text style={styles.termsItemTitle}>{tc(term.title)}</Text>
            </View>
            {index === 0 ? <Text style={styles.termsItemBody}>{tc(term.body)}</Text> : null}
          </View>
        ))}
      </View>

      <View style={styles.cashbackTipsBlock}>
        <Text style={styles.cashbackTipsTitle}>{tc("💡 Cashback Tips")}</Text>
        <Text style={styles.cashbackTipsText}>{tc("Scroll down to read all tips.")}</Text>
      </View>
    </ScrollView>
  );
}
function createGoLinkScreenStyles(colors: ThemeColors) {
  return StyleSheet.create({
  /*
   * Transparent in BOTH presentations. The opaque colors.background here was
   * correct while `/golink` was a <Modal> rendered inside the dock and the
   * route was a fallback nobody reached — the sheet needed its own floor.
   *
   * Now the route IS the way in, registered as `presentation: "transparentModal"`
   * so the tabs stay mounted behind it. An opaque floor cancels that: the scrim
   * (rgba(0,0,0,0.45)) then dims white instead of the page, which is the flat
   * grey the sheet was seen sitting on. The scrim supplies the dimming; the
   * viewport must supply nothing.
   */
  viewport: {
    alignItems: "center",
    backgroundColor: "transparent",
    flex: 1,
    justifyContent: "flex-end",
  },
  homeSheetViewport: {
    backgroundColor: "transparent",
    bottom: 0,
    left: 0,
    position: "absolute",
    right: 0,
    top: 0,
    zIndex: 40,
  },
  scrim: {
    backgroundColor: "rgba(0, 0, 0, 0.45)",
    bottom: 0,
    left: 0,
    position: "absolute",
    right: 0,
    top: 0,
  },
  scrimHitArea: {
    bottom: 0,
    left: 0,
    position: "absolute",
    right: 0,
    top: 0,
  },
  phoneFrame: {
    flex: 1,
    maxWidth: mobileShellLayout.contentMaxWidth,
    width: "100%",
  },
  desktopPhoneFrame: {
    maxWidth: 680,
  },
  page: {
    gap: spacing.homeStackGap,
    justifyContent: "flex-end",
    minHeight: "100%",
    paddingHorizontal: 0,
  },
  desktopPage: {
    justifyContent: "center",
    paddingBottom: spacing.xl,
  },
  sheetChrome: {
    backgroundColor: colors.background,
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    height: webGoLinkModalLayout.sheetMobileHeight,
    maxHeight: "92%",
    minHeight: webGoLinkModalLayout.sheetMobileHeight,
    overflow: "hidden",
    boxShadow: shadows.bottomNavCss,
  },
  desktopSheetChrome: {
    borderBottomLeftRadius: 28,
    borderBottomRightRadius: 28,
    minHeight: webGoLinkModalLayout.sheetMobileHeight,
  },
  sheetToolbar: {
    alignItems: "center",
    flexDirection: "row",
    minHeight: webGoLinkModalLayout.toolbarHeight,
    paddingHorizontal: spacing.sm,
  },
  sheetScroller: {
    flex: 1,
  },
  sheetScrollerContent: {
    gap: spacing.lg,
    paddingBottom: spacing.md,
    paddingHorizontal: 0,
    paddingTop: 4,
  },
  desktopFooter: {
    marginTop: 64,
  },
  toolbarSide: {
    alignItems: "flex-end",
    flex: 1,
  },
  handle: {
    backgroundColor: colors.borderStrong,
    borderRadius: radii.chip,
    height: 4,
    width: 40,
  },
  closeButton: {
    alignItems: "center",
    borderRadius: radii.chip,
    height: 44,
    justifyContent: "center",
    width: 44,
  },
  modalHeroCard: {
    backgroundColor: pickThemed(colors, "#F8FBFF", colors.card),
    borderColor: "#BEE8DE",
    borderRadius: webGoLinkModalLayout.cardRadius,
    borderWidth: 1,
    gap: spacing.sm,
    marginHorizontal: webGoLinkModalLayout.cardMarginHorizontal,
    minHeight: webGoLinkModalLayout.cardMobileMinHeight,
    overflow: "hidden",
    paddingBottom: 16,
    paddingHorizontal: spacing.md,
    paddingTop: 26,
    boxShadow: shadows.cardCss,
  },
  modalHeroBackdrop: {
    backgroundColor: pickThemed(colors, "#EAF4FF", colors.card),
    bottom: 0,
    left: 0,
    position: "absolute",
    right: 0,
    top: 0,
  },
  infoButton: {
    alignItems: "center",
    borderRadius: radii.chip,
    height: 28,
    justifyContent: "center",
    position: "absolute",
    right: 12,
    top: 12,
    width: 28,
    zIndex: 2,
  },
  heroContent: {
    gap: spacing.sm,
  },
  desktopHeroContent: {
    alignItems: "center",
    flexDirection: "row",
  },
  modalIllustrationWrap: {
    alignSelf: "center",
    height: webGoLinkModalLayout.illustrationMobileHeight,
    maxWidth: 360,
    width: "100%",
  },
  illustration: {
    height: "100%",
    width: "100%",
  },
  formArea: {
    flex: 1,
    gap: webGoLinkModalLayout.inputActionGap,
  },
  title: {
    color: colors.accent,
    fontSize: 20,
    fontWeight: "700",
    lineHeight: 25,
    paddingRight: spacing.xl,
  },
  inputShell: {
    alignItems: "center",
    backgroundColor: pickThemed(colors, "rgba(255, 255, 255, 0.82)", colors.field),
    borderColor: "rgba(0, 170, 128, 0.35)",
    borderRadius: radii.md,
    borderWidth: 1,
    flexDirection: "row",
    gap: spacing.sm,
    minHeight: webGoLinkModalLayout.inputHeight,
    // Clip to the radius so the rounded corners don't rasterize "horns" under the focus layer.
    overflow: "hidden",
    paddingHorizontal: spacing.md,
  },
  inputShellError: {
    borderColor: colors.danger,
  },
  input: {
    color: colors.ink,
    flex: 1,
    fontFamily: typography.family,
    fontSize: typography.label,
    fontWeight: typography.bodyWeight,
    minHeight: webGoLinkModalLayout.inputHeight - 2,
    // Web: suppress the orange OS-accent UA focus outline; focus is conveyed by the green border.
    outlineColor: "transparent",
    outlineWidth: 0,
  },
  inputShellFocused: {
    borderColor: colors.primary,
  },
  errorText: {
    color: colors.danger,
    fontSize: typography.caption,
    fontWeight: typography.bodyWeight,
    marginTop: -spacing.sm,
  },
  primaryAction: {
    alignItems: "center",
    backgroundColor: colors.primary,
    borderRadius: radii.chip,
    justifyContent: "center",
    minHeight: webGoLinkModalLayout.actionHeight,
    boxShadow: shadows.cardCss,
  },
  primaryActionText: {
    color: colors.onPrimary,
    fontSize: 20,
    fontWeight: "800",
  },
  resultOverlay: {
    alignItems: "center",
    bottom: 0,
    justifyContent: "center",
    left: 0,
    paddingHorizontal: 16,
    position: "absolute",
    right: 0,
    top: 0,
    zIndex: 90,
  },
  resultBackdrop: {
    backgroundColor: "rgba(0, 0, 0, 0.45)",
    bottom: 0,
    left: 0,
    position: "absolute",
    right: 0,
    top: 0,
  },
  overlayHitArea: {
    bottom: 0,
    left: 0,
    position: "absolute",
    right: 0,
    top: 0,
  },
  resultDialog: {
    backgroundColor: colors.card,
    borderRadius: 24,
    maxHeight: 800,
    maxWidth: 640,
    overflow: "hidden",
    paddingHorizontal: 20,
    paddingVertical: 20,
    width: "100%",
    boxShadow: shadows.bottomNavCss,
  },
  resultCloseButton: {
    alignItems: "center",
    borderRadius: radii.chip,
    height: 44,
    justifyContent: "center",
    position: "absolute",
    right: 12,
    top: 12,
    width: 44,
    zIndex: 2,
  },
  resultScrollerContent: {
    alignItems: "center",
    gap: 16,
    paddingTop: 24,
  },
  resultProductWrap: {
    borderColor: "#F6F6F6",
    borderRadius: 16,
    borderWidth: 1,
    height: 200,
    overflow: "hidden",
    position: "relative",
    width: 200,
  },
  resultMerchantLogo: {
    height: "100%",
    width: "100%",
  },
  resultResolvingWrap: {
    alignItems: "center",
    gap: spacing.md,
    justifyContent: "center",
    minHeight: 200,
    paddingHorizontal: spacing.lg,
  },
  resultProductImage: {
    height: "100%",
    width: "100%",
  },
  resultShopBadge: {
    bottom: 10,
    height: 48,
    position: "absolute",
    right: 10,
    width: 48,
  },
  resultDetails: {
    alignSelf: "stretch",
    gap: spacing.xs,
  },
  resultTitle: {
    color: colors.ink,
    fontSize: 20,
    fontWeight: "400",
    lineHeight: 25,
    paddingRight: 32,
  },
  resultHost: {
    color: colors.muted,
    fontSize: typography.caption,
  },
  resultPriceRow: {
    alignItems: "flex-end",
    flexDirection: "row",
    gap: 6,
    marginTop: spacing.xs,
  },
  resultPriceAmount: {
    color: colors.ink,
    fontSize: 28,
    fontWeight: "600",
    lineHeight: 29,
  },
  resultPriceCurrency: {
    color: colors.ink,
    fontSize: 20,
    fontWeight: "600",
    lineHeight: 24,
  },
  resultCashbackBox: {
    alignSelf: "stretch",
    borderColor: colors.border,
    borderRadius: 8,
    borderWidth: 1,
    overflow: "hidden",
  },
  resultCashbackLine: {
    alignItems: "baseline",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 4,
    paddingHorizontal: 12,
    paddingVertical: 12,
  },
  resultCashbackText: {
    color: colors.ink,
    fontSize: 20,
    fontWeight: "600",
    lineHeight: 24,
  },
  resultTermsButton: {
    alignItems: "center",
    backgroundColor: colors.primarySoft,
    flexDirection: "row",
    justifyContent: "space-between",
    minHeight: 44,
    paddingHorizontal: 12,
  },
  resultTermsLabel: {
    alignItems: "center",
    flex: 1,
    flexDirection: "row",
    gap: spacing.sm,
  },
  resultTermsText: {
    color: colors.primaryDark,
    flex: 1,
    fontSize: typography.caption,
  },
  resultDisclaimer: {
    alignSelf: "stretch",
    color: colors.muted,
    fontSize: 13,
    lineHeight: 17,
  },
  successBar: {
    alignItems: "center",
    backgroundColor: "#052F5F",
    borderRadius: 8,
    flexDirection: "row",
    gap: spacing.sm,
    maxWidth: 347,
    paddingHorizontal: spacing.md,
    paddingVertical: 12,
    width: "100%",
  },
  successText: {
    color: colors.white,
    flex: 1,
    fontSize: 15,
    fontWeight: "400",
  },
  successDismissButton: {
    alignItems: "center",
    borderRadius: radii.chip,
    height: 24,
    justifyContent: "center",
    width: 24,
  },
  shopNowButton: {
    alignItems: "center",
    alignSelf: "center",
    backgroundColor: colors.primary,
    borderRadius: radii.chip,
    flexDirection: "row",
    gap: spacing.xs,
    justifyContent: "center",
    minHeight: 44,
    minWidth: 180,
    paddingHorizontal: spacing.lg,
  },
  shopNowText: {
    color: colors.onPrimary,
    fontSize: typography.body,
    fontWeight: "800",
  },
  termsScrollerContent: {
    gap: spacing.md,
    paddingTop: 8,
  },
  termsHeader: {
    alignItems: "center",
    flexDirection: "row",
    gap: spacing.sm,
  },
  termsBackButton: {
    alignItems: "center",
    borderRadius: radii.chip,
    height: 36,
    justifyContent: "center",
    width: 36,
  },
  termsBackText: {
    color: colors.ink,
    fontSize: 28,
    lineHeight: 30,
  },
  termsTitle: {
    color: colors.ink,
    flex: 1,
    fontSize: 22,
    fontWeight: "600",
    lineHeight: 27,
  },
  termsList: {
    gap: spacing.sm,
  },
  termsItem: {
    backgroundColor: colors.card,
    borderBottomColor: "#B7E7DB",
    borderBottomWidth: 1,
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    boxShadow: shadows.cardCss,
  },
  termsItemHeader: {
    alignItems: "center",
    flexDirection: "row",
    gap: spacing.sm,
  },
  termsHelpDot: {
    alignItems: "center",
    backgroundColor: pickThemed(colors, "#EAF4FF", colors.card),
    borderRadius: radii.chip,
    height: 21,
    justifyContent: "center",
    width: 21,
  },
  termsHelpText: {
    color: colors.primaryDark,
    fontSize: 15,
    fontWeight: "700",
  },
  termsItemTitle: {
    color: colors.ink,
    flex: 1,
    fontSize: typography.body,
    fontWeight: "500",
  },
  termsItemBody: {
    color: colors.muted,
    fontSize: typography.caption,
    lineHeight: 19,
    paddingLeft: 29,
  },
  cashbackTipsBlock: {
    backgroundColor: pickThemed(colors, "#F0FDFA", colors.primarySoft),
    borderColor: colors.border,
    borderRadius: radii.md,
    borderWidth: 1,
    gap: spacing.xs,
    padding: spacing.md,
  },
  cashbackTipsTitle: {
    color: colors.ink,
    fontSize: typography.body,
    fontWeight: "700",
  },
  cashbackTipsText: {
    color: colors.muted,
    fontSize: typography.caption,
    lineHeight: 18,
  },
  card: {
    backgroundColor: colors.card,
    borderColor: colors.border,
    borderRadius: radii.md,
    borderWidth: 1,
    gap: spacing.md,
    padding: spacing.lg,
    boxShadow: shadows.cardCss,
  },
  offscreenGuideCard: {
    left: 12,
    position: "absolute",
    right: 12,
    top: 9999,
  },
  sectionTitle: sectionHeaderStyle(colors),
  stepRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: spacing.md,
  },
  stepBadge: {
    alignItems: "center",
    backgroundColor: colors.primarySoft,
    borderRadius: radii.chip,
    height: 30,
    justifyContent: "center",
    width: 30,
  },
  stepBadgeText: {
    color: colors.accent,
    fontSize: typography.caption,
    fontWeight: "700",
  },
  stepText: {
    color: colors.ink,
    flex: 1,
    fontSize: typography.body,
    fontWeight: "700",
  },
  guidelineOverlay: {
    alignItems: "center",
    bottom: 0,
    justifyContent: "center",
    left: 0,
    paddingHorizontal: 16,
    position: "absolute",
    right: 0,
    top: 0,
    zIndex: 80,
  },
  guidelineBackdrop: {
    backgroundColor: "rgba(0, 0, 0, 0.45)",
    bottom: 0,
    left: 0,
    position: "absolute",
    right: 0,
    top: 0,
  },
  guidelineDialog: {
    backgroundColor: colors.card,
    borderRadius: 24,
    maxHeight: 720,
    maxWidth: 560,
    overflow: "hidden",
    paddingBottom: 32,
    paddingHorizontal: 24,
    paddingTop: 56,
    width: "100%",
    boxShadow: shadows.bottomNavCss,
  },
  guidelineCloseButton: {
    alignItems: "center",
    borderRadius: radii.chip,
    height: 44,
    justifyContent: "center",
    position: "absolute",
    right: 12,
    top: 12,
    width: 44,
    zIndex: 2,
  },
  guidelineFlowWrap: {
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 40,
    minHeight: 90,
    width: "100%",
  },
  guidelineCopyBlock: {
    gap: 4,
  },
  guidelineTitle: {
    color: colors.ink,
    fontSize: 22,
    fontWeight: "600",
    lineHeight: 27,
  },
  guidelineSubtitle: {
    color: colors.muted,
    fontSize: 17,
    lineHeight: 22,
  },
  guidelineStepList: {
    marginTop: 24,
  },
  guidelineStepRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 16,
    paddingVertical: 8,
  },
  guidelineMiddleStepRow: {
    borderBottomColor: colors.border,
    borderBottomWidth: 1,
    borderTopColor: colors.border,
    borderTopWidth: 1,
  },
  guidelineStepThumb: {
    borderRadius: 12,
    height: 96,
    overflow: "hidden",
    width: 96,
  },
  guidelineStepText: {
    color: colors.ink,
    flex: 1,
    fontSize: 15,
    lineHeight: 20,
  },
});
}
