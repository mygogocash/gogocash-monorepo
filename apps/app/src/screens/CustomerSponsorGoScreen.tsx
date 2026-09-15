import { useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, View } from "react-native";

import {
  openSponsorGoDestination,
  resolveSponsorGoRedirect,
} from "@mobile/api/sponsorGoRedirect";
import {
  trackAffiliateDeeplinkGenerated,
  trackAffiliateLinkFailed,
  trackAffiliateLinkOpened,
  trackCashbackActivationStarted,
} from "@mobile/analytics/events";
import {
  consumePendingSponsorGoIntent,
  setPendingSponsorGoIntent,
} from "@mobile/auth/pendingSponsorGoIntent";
import { buildLoginRedirectWithCallback } from "@mobile/auth/routeGuard";
import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { hasUsableMobileSessionToken } from "@mobile/auth/sessionValidity";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { getMobileEnv } from "@mobile/config/env";
import { useThemeColors } from "@mobile/theme/ThemeProvider";
import { Text } from "@mobile/theme/AppText";
import { useCopy } from "@mobile/i18n/useCopy";

/**
 * Customer hop for `api…/go/{code}` (#2464 / #2465). Guest → pending intent +
 * login-then-mint. Authed → JSON resolve + openTrackedDestination (Week A mint
 * on API). Mint fail stays recoverable — never opens a raw merchant URL.
 */
export function CustomerSponsorGoScreen() {
  const tc = useCopy();
  const colors = useThemeColors();
  const router = useRouter();
  const params = useLocalSearchParams<{ code?: string | string[] }>();
  const raw = params.code;
  const code = (Array.isArray(raw) ? raw[0] : raw)?.trim() || "";
  const { isAuthed, ready: authReady } = useAuthGuardSession();
  const session = useMobileSessionSnapshot();
  const env = getMobileEnv();
  const hasIdentity = hasUsableMobileSessionToken(session, env.accountDataSource);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const startedRef = useRef(false);

  const runResolve = useCallback(async () => {
    setBusy(true);
    setMessage(null);
    try {
      consumePendingSponsorGoIntent(code);
      const result = await resolveSponsorGoRedirect(code);
      if (!result.ok) {
        if (
          result.reason === "login_required" ||
          result.reason === "missing_auth"
        ) {
          setPendingSponsorGoIntent(code);
          trackCashbackActivationStarted(null, {
            brandId: code,
            source: "sponsored_quest_login_then_mint",
          });
          router.replace(
            buildLoginRedirectWithCallback(
              `/go/${encodeURIComponent(code)}`,
            ) as never,
          );
          return;
        }
        trackAffiliateLinkFailed(null, {
          brandId: code,
          failureStage: "mint",
          failureReason: result.message || "sponsor_go_failed",
        });
        setMessage(result.message || tc("Could not open this sponsored link."));
        return;
      }

      trackAffiliateDeeplinkGenerated(null, {
        brandId: code,
        linkType: "sponsor_go",
        sourceFlow: "sponsored_quest",
        affSub: result.click_id || undefined,
      });

      const opened = await openSponsorGoDestination(result.location);
      if (opened === "blocked") {
        trackAffiliateLinkFailed(null, {
          brandId: code,
          failureStage: "open",
          failureReason: "blocked",
        });
        setMessage(tc("Could not open this sponsored link."));
        return;
      }

      trackAffiliateLinkOpened(null, {
        brandId: code,
        openMethod: "external",
        brandName: code,
        inventoryKind: "offer",
      });
    } finally {
      setBusy(false);
    }
  }, [code, router, tc]);

  useEffect(() => {
    if (!authReady || !code || startedRef.current) return;

    if (!isAuthed || !hasIdentity) {
      startedRef.current = true;
      setPendingSponsorGoIntent(code);
      trackCashbackActivationStarted(null, {
        brandId: code,
        source: "sponsored_quest_login_then_mint",
      });
      router.replace(
        buildLoginRedirectWithCallback(`/go/${encodeURIComponent(code)}`) as never,
      );
      return;
    }

    startedRef.current = true;
    void runResolve();
  }, [authReady, isAuthed, hasIdentity, code, router, runResolve]);

  return (
    <View
      style={{
        flex: 1,
        alignItems: "center",
        justifyContent: "center",
        padding: 24,
        backgroundColor: colors.background,
      }}
    >
      {message ? (
        <View style={{ alignItems: "center", gap: 16 }}>
          <Text style={{ color: colors.ink, textAlign: "center" }}>
            {message}
          </Text>
          <MotionPressable
            accessibilityRole="button"
            accessibilityLabel={tc("Try again")}
            disabled={busy}
            onPress={() => {
              void runResolve();
            }}
            style={{
              paddingHorizontal: 20,
              paddingVertical: 12,
              borderRadius: 12,
              backgroundColor: colors.primary,
            }}
          >
            <Text style={{ color: colors.background, fontWeight: "700" }}>
              {tc("Try again")}
            </Text>
          </MotionPressable>
          <MotionPressable
            accessibilityRole="button"
            accessibilityLabel={tc("Back to Quest")}
            onPress={() => router.replace("/quest" as never)}
          >
            <Text style={{ color: colors.muted, textAlign: "center" }}>
              {tc("Back to Quest")}
            </Text>
          </MotionPressable>
        </View>
      ) : (
        <>
          <ActivityIndicator color={colors.primary} />
          <Text style={{ marginTop: 12, color: colors.muted, textAlign: "center" }}>
            {tc("Opening sponsored shop…")}
          </Text>
        </>
      )}
    </View>
  );
}
