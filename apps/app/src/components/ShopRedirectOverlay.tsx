import { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Animated,
  Image,
  StyleSheet,
  View,
} from "react-native";

import logoMarkImage from "../../assets/nav/logo.png";
import { GuideButton } from "@mobile/design/guide/GuideControls";
import { GText } from "@mobile/design/guide/GuideText";
import type { GuidePalette } from "@mobile/design/guide/guideTokens";
import { useGuide, useGuideStyles } from "@mobile/design/guide/useGuide";
import { motion } from "@mobile/theme/motion";
import { radii } from "@mobile/theme/tokens";
import { useCopy } from "@mobile/i18n/useCopy";

// The "Moving to <brand> . . ." interstitial shown after Shop Now. Completion is
// driven by the PARENT (CustomerShopDetailScreen): it opens the merchant the
// moment the per-user tracking link is minted. A failed mint stays on this
// screen until the member goes back to GoGoCash. Cashback CTAs do not expose an
// untracked merchant bypass. The GoGoCash -> brand logo pair signals the
// hand-off. Colours, sizes and the button come from the design guide.
const PENDING_ESCAPE_AFTER_MS = 12_000;

/**
 * What the parent decides when a pending redirect outlives the timer:
 * `retrying` (it started the one automatic retry and restarts the timer),
 * `show_escape` (reveal "Stay on GoGoCash") or `show_continue` (it switches
 * to the failed wall).
 */
export type PendingRedirectTimeout = "retrying" | "show_escape" | "show_continue";

/*
 * Owner decision, 13 Nov 2026: every failed link shows one screen. The member
 * goes back to GoGoCash and never reaches the shop without our link.
 */
const NOT_WORKING_TITLE = "{brand} tracking isn't working";
const NOT_WORKING_LINE =
  "Cashback tracking is temporarily unavailable for this shop. Please try again shortly.";

export function ShopRedirectOverlay({
  brand,
  failed = false,
  logoUri,
  onCancel,
  onCancelPending,
  onPendingTimeout,
  pendingEpoch = 0,
  pendingEscapeAfterMs = PENDING_ESCAPE_AFTER_MS,
}: {
  brand: string;
  /** A failed mint stays closed until the member goes back to GoGoCash. */
  failed?: boolean;
  /** Brand-partner square logo (shop.logoUri); falls back to the initial. */
  logoUri?: string;
  /** "Go back": the only way off a failed link (owner, 13 Nov 2026). */
  onCancel?: () => void;
  /** Lets a member leave a redirect that never commits navigation. */
  onCancelPending?: () => void;
  /**
   * Fires when a pending redirect outlives `pendingEscapeAfterMs`.
   * `retrying` restarts the timer. `show_escape` reveals Stay.
   * `show_continue` lets the parent switch to the failed screen.
   */
  onPendingTimeout?: () => PendingRedirectTimeout;
  /**
   * Bumps to restart the stall timer: when an automatic retry starts, and
   * when a web navigation is issued.
   */
  pendingEpoch?: number;
  /** Test seam for the pending-redirect bound. */
  pendingEscapeAfterMs?: number;
}) {
  const g = useGuide();
  const styles = useGuideStyles(createShopRedirectOverlayStyles);
  const tc = useCopy();
  const fade = useRef(new Animated.Value(0)).current;
  const [escapeVisible, setEscapeVisible] = useState(false);
  const onPendingTimeoutRef = useRef(onPendingTimeout);
  onPendingTimeoutRef.current = onPendingTimeout;
  useEffect(() => {
    Animated.timing(fade, {
      duration: motion.duration.base,
      easing: motion.easing.out,
      toValue: 1,
      useNativeDriver: motion.useNativeDriver,
    }).start();
  }, [fade]);

  // #5242 review N1: the timer depends on whether a cancel handler exists,
  // not on its identity, so a parent re-render never restarts it.
  const hasCancelPending = onCancelPending != null;

  useEffect(() => {
    setEscapeVisible(false);
    if (failed || !hasCancelPending) return;
    const timer = setTimeout(() => {
      const handler = onPendingTimeoutRef.current;
      const decision = handler?.();
      if (!handler || decision === "show_escape") {
        setEscapeVisible(true);
      }
    }, pendingEscapeAfterMs);
    return () => clearTimeout(timer);
  }, [failed, hasCancelPending, pendingEpoch, pendingEscapeAfterMs]);

  /*
   * Both headings paint the brand in the guide's word green, so each needs
   * its own nested text and cannot be one tc() call. Splitting the TRANSLATED
   * template on the placeholder keeps that styling and still lets Thai put the
   * brand where its grammar wants it — hard-coding a "Moving to " prefix around
   * `{brand}` would have pinned English word order into every locale.
   */
  const [movingToPrefix, movingToSuffix = ""] = tc(
    "Moving to {brand} . . .",
  ).split("{brand}");
  const [notWorkingPrefix, notWorkingSuffix = ""] =
    tc(NOT_WORKING_TITLE).split("{brand}");

  return (
    <Animated.View
      accessibilityLabel={
        failed
          ? tc(NOT_WORKING_TITLE).replace("{brand}", brand)
          : tc("Moving to {brand}").replace("{brand}", brand)
      }
      accessibilityRole="alert"
      style={[styles.overlay, { opacity: fade }]}
    >
      <View style={styles.content}>
        <View style={styles.logoRow}>
          <Image
            accessibilityLabel="GoGoCash"
            resizeMode="contain"
            source={logoMarkImage}
            style={styles.gogocashLogo}
            testID="shop-redirect-gogocash-logo"
          />
          <GText accessibilityElementsHidden bold color={g.green} size={28}>
            {"→"}
          </GText>
          {logoUri ? (
            <Image
              accessibilityLabel={tc("{brand} logo").replace("{brand}", brand)}
              resizeMode="contain"
              source={{ uri: logoUri }}
              style={styles.partnerLogo}
              testID="shop-redirect-partner-logo"
            />
          ) : (
            <View
              style={[styles.partnerLogo, styles.partnerLogoFallback]}
              testID="shop-redirect-partner-logo-fallback"
            >
              <GText bold size={28}>
                {brand.slice(0, 1).toUpperCase()}
              </GText>
            </View>
          )}
        </View>
        {failed ? (
          <>
            <GText bold size={28} style={styles.title}>
              {notWorkingPrefix}
              <GText bold color={g.greenText} size={28}>
                {brand}
              </GText>
              {notWorkingSuffix}
            </GText>
            <GText color={g.ink2} size={16} style={styles.line}>
              {tc(NOT_WORKING_LINE)}
            </GText>
            <GuideButton
              label={tc("Go back")}
              onPress={() => onCancel?.()}
              style={styles.goBack}
              testID="shop-redirect-go-back"
            />
          </>
        ) : (
          <>
            <GText bold size={28} style={styles.title}>
              {movingToPrefix}
              <GText bold color={g.greenText} size={28}>
                {brand}
              </GText>
              {movingToSuffix}
            </GText>
            <View style={styles.spinnerWrap}>
              <ActivityIndicator color={g.green} size="large" />
            </View>
            <GText color={g.ink2} size={16} style={styles.centered}>
              {tc(
                "Securing your cashback tracking link. Please keep this page open.",
              )}
            </GText>
            {onCancelPending && escapeVisible ? (
              <GuideButton
                label={tc("Stay on GoGoCash")}
                onPress={onCancelPending}
                style={styles.goBack}
                testID="shop-redirect-stay"
              />
            ) : null}
          </>
        )}
      </View>
    </Animated.View>
  );
}

function createShopRedirectOverlayStyles(g: GuidePalette) {
  return StyleSheet.create({
    overlay: {
      alignItems: "center",
      backgroundColor: g.page,
      bottom: 0,
      justifyContent: "center",
      left: 0,
      paddingHorizontal: 32,
      position: "absolute",
      right: 0,
      top: 0,
      zIndex: 100,
    },
    content: {
      alignItems: "center",
      maxWidth: 420,
      width: "100%",
    },
    logoRow: {
      alignItems: "center",
      flexDirection: "row",
      gap: 16,
      justifyContent: "center",
      marginBottom: 28,
    },
    gogocashLogo: {
      height: 56,
      width: 56,
    },
    partnerLogo: {
      backgroundColor: g.card,
      borderColor: g.line,
      borderRadius: radii.md,
      borderWidth: 1,
      height: 56,
      width: 56,
    },
    partnerLogoFallback: {
      alignItems: "center",
      justifyContent: "center",
    },
    title: {
      textAlign: "center",
    },
    centered: {
      textAlign: "center",
    },
    line: {
      marginTop: 16,
      textAlign: "center",
    },
    spinnerWrap: {
      alignItems: "center",
      justifyContent: "center",
      marginVertical: 32,
      minHeight: 80,
    },
    goBack: {
      alignSelf: "stretch",
      marginTop: 28,
    },
  });
}
