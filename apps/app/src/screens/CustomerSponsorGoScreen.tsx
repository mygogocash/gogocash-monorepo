import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Text, View } from "react-native";

import {
  openSponsorGoDestination,
  resolveSponsorGoRedirect,
} from "@mobile/api/sponsorGoRedirect";
import {
  consumePendingSponsorGoIntent,
  setPendingSponsorGoIntent,
} from "@mobile/auth/pendingSponsorGoIntent";
import { buildLoginRedirectWithCallback } from "@mobile/auth/routeGuard";
import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { hasUsableMobileSessionToken } from "@mobile/auth/sessionValidity";
import { getMobileEnv } from "@mobile/config/env";
import { useThemeColors } from "@mobile/theme/ThemeProvider";
import { useCopy } from "@mobile/i18n/useCopy";

/**
 * Customer hop for `api…/go/{code}` (#2464). Guest → pending intent + login.
 * Authed → JSON resolve + openTrackedDestination (Week A mint path on API).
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
  const startedRef = useRef(false);

  useEffect(() => {
    if (!authReady || !code || startedRef.current) return;

    if (!isAuthed || !hasIdentity) {
      startedRef.current = true;
      setPendingSponsorGoIntent(code);
      router.replace(
        buildLoginRedirectWithCallback(`/go/${encodeURIComponent(code)}`) as never,
      );
      return;
    }

    startedRef.current = true;
    void (async () => {
      // Consume matching pending intent if present (post-login resume).
      consumePendingSponsorGoIntent(code);
      const result = await resolveSponsorGoRedirect(code);
      if (!result.ok) {
        if (result.reason === "login_required" || result.reason === "missing_auth") {
          setPendingSponsorGoIntent(code);
          router.replace(
            buildLoginRedirectWithCallback(
              `/go/${encodeURIComponent(code)}`,
            ) as never,
          );
          return;
        }
        setMessage(result.message || tc("Could not open this sponsored link."));
        return;
      }
      const opened = await openSponsorGoDestination(result.location);
      if (opened === "blocked") {
        setMessage(tc("Could not open this sponsored link."));
      }
    })();
  }, [authReady, isAuthed, hasIdentity, code, router]);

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
        <Text style={{ color: colors.ink, textAlign: "center" }}>{message}</Text>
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
