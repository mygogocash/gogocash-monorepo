import { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Animated,
  Image,
  Pressable,
  StyleSheet,
  View,
} from "react-native";

import logoMarkImage from "../../assets/nav/logo.png";
import { motion } from "@mobile/theme/motion";
import { Text } from "@mobile/theme/AppText";
import {
  isRetryableMintFailureKind,
  type MintFailureKind,
} from "@mobile/features/mintFailureKind";
import { useCopy } from "@mobile/i18n/useCopy";
import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { radii, typography } from "@mobile/theme/tokens";

// The "Moving to <brand> . . ." interstitial shown after Shop Now. Completion is
// driven by the PARENT (CustomerShopDetailScreen): it opens the merchant the
// moment the per-user tracking link is minted. A failed mint stays on this
// interstitial until the member retries or stays in GoGoCash. Cashback CTAs do
// not expose an untracked merchant bypass. The GoGoCash -> brand logo pair
// signals the hand-off.
const REDIRECT_BRAND_GREEN = "#00B14F";
const PENDING_ESCAPE_AFTER_MS = 12_000;

/**
 * What the parent decides when a pending redirect outlives the timer:
 * `retrying` (it started the one automatic retry and restarts the timer),
 * `show_escape` (reveal "Stay on GoGoCash") or `show_continue` (it switches
 * to the failed wall).
 */
export type PendingRedirectTimeout = "retrying" | "show_escape" | "show_continue";

/**
 * What the member is told, keyed on the failure itself.
 *
 * This used to read `onRetry ? "…did not activate in time…" : "…could not be
 * activated…"`, which made the sentence a side effect of a retryability
 * decision taken in the screen. When that decision was wrong — a 503 fence
 * classed as a retryable server error — the overlay told the member trying
 * again usually works, above a button that could never succeed.
 *
 * Defaults to the unrecoverable wording: the honest thing to say when the
 * caller has not established that a retry can help.
 *
 * A total `Record<MintFailureKind, string>` on purpose: this is the ONLY
 * compiler-enforced exhaustiveness site for the union, so a new kind cannot be
 * added without deciding what the member is told. Do not convert it to a lookup
 * by key — that would trade the only `tsc` guard for a runtime miss.
 */
const FAILURE_DISCLOSURE: Record<MintFailureKind, string> = {
  transient:
    "Cashback tracking did not activate in time. Trying again usually works.",
  provider:
    "Cashback tracking is temporarily unavailable for this shop. Please try again shortly.",
  unrecoverable:
    "Cashback tracking could not be activated. Stay on GoGoCash and try again later.",
  // #1398 — names the cause and a remedy the member can perform right now.
  // Deliberately no "try again later": the wall is theirs to clear. "Review",
  // not "Accept", because the re-opened notice renders Accept disabled when the
  // runtime Terms document has not resolved the byte-exact revision, and
  // promising acceptance there would just build a second dead end.
  consent:
    "Cashback tracking needs the updated Terms of Service accepted first. Review and accept now, then start this shopping trip again.",
  quota:
    "This month's cashback-link budget for new shops is used up. Shops you already activated still work. Use one of those, or come back next month.",
};

export function ShopRedirectOverlay({
  brand,
  failed = false,
  failureKind = "unrecoverable",
  logoUri,
  onCancel,
  onCancelPending,
  onPendingTimeout,
  onRetry,
  onReviewTerms,
  pendingEpoch = 0,
  pendingEscapeAfterMs = PENDING_ESCAPE_AFTER_MS,
  retryExhausted = false,
}: {
  brand: string;
  /** A failed mint stays closed until the member explicitly chooses a path. */
  failed?: boolean;
  /**
   * Which failure this is, so the copy can say something true. Independent of
   * `onRetry`: a caller may offer a retry for a provider outage, but the
   * sentence must never claim a retry helps when it cannot.
   */
  failureKind?: MintFailureKind;
  /** Brand-partner square logo (shop.logoUri); falls back to the initial. */
  logoUri?: string;
  onCancel?: () => void;
  /** Lets a member leave a redirect that never commits navigation. */
  onCancelPending?: () => void;
  /**
   * Fires when a pending redirect outlives `pendingEscapeAfterMs`.
   * `retrying` restarts the timer. `show_escape` reveals Stay.
   * `show_continue` lets the parent switch to the failed wall.
   */
  onPendingTimeout?: () => PendingRedirectTimeout;
  /**
   * Bumps to restart the stall timer: when an automatic retry starts, and
   * when a web navigation is issued.
   */
  pendingEpoch?: number;
  /**
   * The one automatic retry already failed or the redirect is still stalled.
   * Changes the copy only on a wall that offers Try again.
   */
  retryExhausted?: boolean;
  /**
   * Offered ONLY for transient mint failures (#1251). The caller decides
   * retryability; passing this for a deterministic failure would promise a
   * recovery that cannot happen and bury the honest continue path.
   */
  onRetry?: () => void;
  /**
   * Offered ONLY for a `consent` failure (#1398). Distinct from `onRetry` on
   * purpose: re-running the mint walks straight back into the same 428, so the
   * remedy is to surface the Terms prompt, not to try harder.
   */
  onReviewTerms?: () => void;
  /** Test seam for the pending-redirect bound. */
  pendingEscapeAfterMs?: number;
}) {
  const styles = useThemedStyles(createShopRedirectOverlayStyles);
  const tc = useCopy();
  const fade = useRef(new Animated.Value(0)).current;
  const [escapeVisible, setEscapeVisible] = useState(false);
  const onPendingTimeoutRef = useRef(onPendingTimeout);
  onPendingTimeoutRef.current = onPendingTimeout;
  // #5242: "Try again, or go back" promises a Try again button, so like every
  // sentence on this wall it follows the failure kind, never a callback: only
  // a kind a retry can help gets it. A consent, quota or unrecoverable wall
  // keeps its own disclosure and "Stay on GoGoCash" after the automatic retry.
  const showRetryExhausted =
    retryExhausted && isRetryableMintFailureKind(failureKind);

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
   * The interstitial heading paints the brand in the partner green, so it needs
   * its own nested <Text> and cannot be one tc() call. Splitting the TRANSLATED
   * template on the placeholder keeps that styling and still lets Thai put the
   * brand where its grammar wants it — hard-coding a "Moving to " prefix around
   * `{brand}` would have pinned English word order into every locale.
   */
  const [movingToPrefix, movingToSuffix = ""] = tc(
    "Moving to {brand} . . .",
  ).split("{brand}");

  return (
    <Animated.View
      accessibilityLabel={
        failed
          ? tc(
              failureKind === "consent"
                ? "Accept the updated Terms to shop {brand}"
                : "Cashback tracking unavailable for {brand}",
            ).replace("{brand}", brand)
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
          <Text accessibilityElementsHidden style={styles.arrow}>
            {"→"}
          </Text>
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
              <Text style={styles.partnerLogoFallbackText}>
                {brand.slice(0, 1).toUpperCase()}
              </Text>
            </View>
          )}
        </View>
        {failed ? (
          <>
            <Text style={styles.heading}>
              {tc(
                failureKind === "consent"
                  ? "Accept the updated Terms"
                  : "Cashback tracking unavailable",
              )}
            </Text>
            <Text style={styles.failureDisclosure}>
              {showRetryExhausted
                ? tc(
                    "The cashback link did not open. Try again, or go back.",
                  )
                : tc(FAILURE_DISCLOSURE[failureKind])}
            </Text>
            <View style={styles.failureActions}>
              {/*
                #1398 — the consent remedy leads, and it is the only primary on
                a consent wall: `onRetry` is undefined there (a 428 is not
                retryable), so exactly one filled button ever renders. Gated on
                the kind as well as the callback so a caller that passes it
                unconditionally cannot offer "Review Terms" for a 503.
              */}
              {onReviewTerms && failureKind === "consent" ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={onReviewTerms}
                  style={[styles.failureButton, styles.retryButton]}
                >
                  <Text style={styles.retryButtonText}>
                    {tc("Review Terms now")}
                  </Text>
                </Pressable>
              ) : null}
              {/*
                Retry leads on purpose (#1251). The mint the client abandoned
                completes server-side and is cached, so this is usually a
                one-tap recovery — it must outrank the two paths that forfeit
                the member's cashback.
              */}
              {onRetry ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={onRetry}
                  style={[styles.failureButton, styles.retryButton]}
                >
                  <Text style={styles.retryButtonText}>{tc("Try again")}</Text>
                </Pressable>
              ) : null}
              <Pressable
                accessibilityRole="button"
                onPress={onCancel}
                style={[styles.failureButton, styles.cancelButton]}
              >
                <Text style={styles.cancelButtonText}>
                  {showRetryExhausted ? tc("Go back") : tc("Stay on GoGoCash")}
                </Text>
              </Pressable>
            </View>
          </>
        ) : (
          <>
            <Text style={styles.heading}>
              {movingToPrefix}
              <Text style={styles.brand}>{brand}</Text>
              {movingToSuffix}
            </Text>
            <View style={styles.spinnerWrap}>
              <ActivityIndicator color={REDIRECT_BRAND_GREEN} size="large" />
            </View>
            <Text style={styles.fallback}>
              {tc(
                "Securing your cashback tracking link. Please keep this page open.",
              )}
            </Text>
            {onCancelPending && escapeVisible ? (
              <Pressable
                accessibilityRole="button"
                onPress={onCancelPending}
                style={[
                  styles.failureButton,
                  styles.cancelButton,
                  styles.pendingCancel,
                ]}
              >
                <Text style={styles.cancelButtonText}>
                  {tc("Stay on GoGoCash")}
                </Text>
              </Pressable>
            ) : null}
          </>
        )}
      </View>
    </Animated.View>
  );
}

function createShopRedirectOverlayStyles(colors: ThemeColors) {
  return StyleSheet.create({
    overlay: {
      alignItems: "center",
      backgroundColor: pickThemed(
        colors,
        "rgba(255, 255, 255, 0.97)",
        colors.background,
      ),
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
    arrow: {
      color: REDIRECT_BRAND_GREEN,
      fontFamily: typography.family,
      fontSize: 28,
      fontWeight: "700",
    },
    partnerLogo: {
      backgroundColor: pickThemed(colors, "#FFFFFF", colors.card),
      borderColor: pickThemed(colors, "rgba(0,0,0,0.06)", colors.border),
      borderRadius: radii.md,
      borderWidth: 1,
      height: 56,
      width: 56,
    },
    partnerLogoFallback: {
      alignItems: "center",
      justifyContent: "center",
    },
    partnerLogoFallbackText: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 28,
      fontWeight: "700",
    },
    heading: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 28,
      fontWeight: "600",
      lineHeight: 34,
      textAlign: "center",
    },
    brand: {
      color: REDIRECT_BRAND_GREEN,
      fontWeight: "700",
    },
    spinnerWrap: {
      alignItems: "center",
      justifyContent: "center",
      marginVertical: 32,
      minHeight: 80,
    },
    fallback: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 17,
      lineHeight: 22,
      textAlign: "center",
    },
    failureDisclosure: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 17,
      lineHeight: 22,
      marginTop: 16,
      textAlign: "center",
    },
    failureActions: {
      gap: 12,
      marginTop: 28,
      width: "100%",
    },
    failureButton: {
      alignItems: "center",
      borderRadius: radii.chip,
      justifyContent: "center",
      minHeight: 48,
      paddingHorizontal: 18,
      paddingVertical: 12,
    },
    retryButton: {
      backgroundColor: REDIRECT_BRAND_GREEN,
    },
    retryButtonText: {
      // UX-01: white on the #00B14F retry fill is 2.84:1; the near-black
      // onPrimaryDark clears 5.87:1 on the same fill in both themes.
      color: colors.onPrimaryDark,
      fontFamily: typography.family,
      fontSize: 17,
      fontWeight: "700",
      textAlign: "center",
    },
    cancelButton: {
      borderColor: colors.border,
      borderWidth: 1,
    },
    pendingCancel: {
      marginTop: 28,
      width: "100%",
    },
    cancelButtonText: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 17,
      fontWeight: "600",
    },
  });
}
