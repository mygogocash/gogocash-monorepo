import { useEffect, useState, type ComponentType } from "react";
import { Platform, Pressable, StyleSheet, useColorScheme, View } from "react-native";
import type { ErrorBoundaryProps } from "expo-router";

import { readStoredLocaleSync } from "@mobile/i18n/localeStorage";
import {
  isSupportedLocale,
  resolveGuestLocale,
  resolveLocale,
  type Locale,
} from "@mobile/i18n/locales";
import { translateCopy } from "@mobile/i18n/messages";
import {
  goHomeWebLocation,
  readBrowserOffline,
  readWebSessionStorage,
  reloadWebLocation,
  tryOneShotReloadForStaleChunk,
  type StaleChunkReloadResult,
} from "@mobile/navigation/staleChunkRecovery";
import { captureHandledException } from "@mobile/observability/client";
import { Text } from "@mobile/theme/AppText";
import { getColorsForTheme, type ThemeColors } from "@mobile/theme/colorPalettes";
import { MINIMUM_TAP_TARGET } from "@mobile/theme/tapTarget";
import { radii, spacing, typography } from "@mobile/theme/tokens";

/**
 * Root ErrorBoundary for the member web app (#5673).
 *
 * expo-router wraps the root layout in its `Try` only when `app/_layout.tsx`
 * exports a truthy `ErrorBoundary` (expo-router `useScreens.js` `fromImport`).
 * `RootErrorBoundary` is therefore `undefined` on iOS and Android: no `Try` is
 * added, and a native render crash stays an uncaught, fatal error recorded as a
 * crash, exactly as before this boundary existed.
 *
 * On web, every error that reaches the root lands here:
 * - a stale chunk from a tab that outlived a deploy gets one full reload, when
 *   the reload cannot loop (see staleChunkRecovery.ts);
 * - anything else is reported once with `captureHandledException` (Sentry, plus
 *   PostHog `$exception`), then a translated fallback offers a full reload and
 *   a way Home. The raw error text and chunk URL are never shown.
 *
 * The boundary sits above AppProviders, so the fallback reads no context: the
 * locale comes from the stored choice or the page, and colours from the OS
 * colour scheme.
 */

const FALLBACK_COPY = {
  error: {
    title: "We could not load this page",
    body: "Something went wrong. Please try again.",
  },
  offline: {
    title: "You are offline",
    body: "Reconnect to the internet, then try again.",
  },
  tryAgain: "Try again",
  goHome: "Go to Home",
} as const;

export const ROOT_ERROR_FALLBACK_TEST_ID = "root-error-fallback";

/** Same order as LocaleProvider on web: stored choice, then page lang, then browser. */
function resolveFallbackLocale(): Locale {
  const stored = readStoredLocaleSync();
  if (isSupportedLocale(stored)) return stored;

  let documentLang: string | null = null;
  let browserLang: string | null = null;
  try {
    documentLang = typeof document === "undefined" ? null : document.documentElement.lang;
    browserLang = typeof navigator === "undefined" ? null : navigator.language;
  } catch {
    // Fall through to the defaults below.
  }
  return resolveGuestLocale(documentLang, resolveLocale(browserLang));
}

function RootErrorFallback({ variant }: { variant: "error" | "offline" }) {
  const scheme = useColorScheme();
  const styles = createStyles(getColorsForTheme(scheme === "dark" ? "dark" : "light"));
  const locale = resolveFallbackLocale();
  const tc = (english: string) => translateCopy(english, locale);
  const copy = FALLBACK_COPY[variant];

  return (
    <View style={styles.page} testID={ROOT_ERROR_FALLBACK_TEST_ID}>
      <View accessibilityRole="alert" style={styles.panel}>
        <Text accessibilityRole="header" style={styles.title}>
          {tc(copy.title)}
        </Text>
        <Text style={styles.body}>{tc(copy.body)}</Text>
        <Pressable
          accessibilityRole="button"
          onPress={reloadWebLocation}
          style={[styles.button, styles.primaryButton]}
        >
          <Text style={[styles.buttonLabel, styles.primaryLabel]}>{tc(FALLBACK_COPY.tryAgain)}</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          onPress={goHomeWebLocation}
          style={[styles.button, styles.secondaryButton]}
        >
          <Text style={[styles.buttonLabel, styles.secondaryLabel]}>{tc(FALLBACK_COPY.goHome)}</Text>
        </Pressable>
      </View>
    </View>
  );
}

function WebRootErrorRecovery({ error }: ErrorBoundaryProps) {
  const [outcome, setOutcome] = useState<StaleChunkReloadResult | null>(null);

  // Once per error: `Try` hands a new error object for each new crash.
  useEffect(() => {
    const result = tryOneShotReloadForStaleChunk({
      error,
      isOffline: readBrowserOffline(),
      isWeb: true,
      reload: reloadWebLocation,
      storage: readWebSessionStorage(),
    });

    // A reload in progress or an offline navigation is not a defect. Every
    // other outcome is: a render crash, or a chunk the one reload did not fix.
    if (result !== "reloaded" && result !== "offline") {
      captureHandledException(error, {
        stale_chunk_recovery: result,
        surface: "root_error_boundary",
      });
    }
    setOutcome(result);
  }, [error]);

  // Nothing until the effect decides; nothing while the page reloads.
  if (outcome === null || outcome === "reloaded") return null;
  return <RootErrorFallback variant={outcome === "offline" ? "offline" : "error"} />;
}

/**
 * The web boundary. Rethrows on any other platform, so a mistaken native
 * export still lets the crash escape as an uncaught error.
 */
export function WebRootErrorBoundary(props: ErrorBoundaryProps) {
  if (Platform.OS !== "web") throw props.error;
  return <WebRootErrorRecovery {...props} />;
}

/** What `app/_layout.tsx` exports as `ErrorBoundary`: web only, `undefined` on native. */
export const RootErrorBoundary: ComponentType<ErrorBoundaryProps> | undefined =
  Platform.OS === "web" ? WebRootErrorBoundary : undefined;

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    page: {
      alignItems: "center",
      backgroundColor: colors.background,
      flex: 1,
      justifyContent: "center",
      padding: spacing.lg,
    },
    panel: {
      backgroundColor: colors.card,
      borderRadius: radii.lg,
      gap: spacing.md,
      maxWidth: 420,
      padding: spacing.lg,
      width: "100%",
    },
    title: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: typography.title,
      fontWeight: typography.titleWeight,
      lineHeight: typography.titleLineHeight,
      textAlign: "center",
    },
    body: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.body,
      lineHeight: typography.bodyLineHeight,
      textAlign: "center",
    },
    button: {
      alignItems: "center",
      borderRadius: radii.chip,
      justifyContent: "center",
      minHeight: MINIMUM_TAP_TARGET * 2,
      paddingHorizontal: spacing.lg,
    },
    primaryButton: {
      backgroundColor: colors.primary,
    },
    secondaryButton: {
      borderColor: colors.borderStrong,
      borderWidth: StyleSheet.hairlineWidth,
    },
    buttonLabel: {
      fontFamily: typography.family,
      fontSize: typography.action,
      fontWeight: typography.actionWeight,
      lineHeight: typography.actionLineHeight,
    },
    primaryLabel: {
      color: colors.onPrimary,
    },
    secondaryLabel: {
      color: colors.ink,
    },
  });
}
