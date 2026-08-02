import { Link, usePathname, useRouter } from "expo-router";
import { useQueryClient } from "@tanstack/react-query";
import {
  type PropsWithChildren,
  useCallback,
  useEffect,
  useState,
} from "react";
import { AppState, Pressable, StyleSheet, Text, View } from "react-native";

import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import {
  clearMobileAppSession,
  didClearAuthoritativeMobileSession,
} from "@mobile/auth/session";
import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { CustomerRouteState } from "@mobile/components/CustomerRouteState";
import { getMobileEnv } from "@mobile/config/env";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { radii, spacing, typography } from "@mobile/theme/tokens";
import {
  captureHandledException,
  resetObservabilityIdentity,
} from "@mobile/observability/client";
import {
  acceptCurrentTerms,
  canAcceptTermsRevision,
  fetchTermsAcceptanceStatus,
  isLegalReacceptanceAllowedPath,
  type LegalAcceptanceApi,
  type TermsAcceptanceStatus,
} from "./legalAcceptance";
import {
  resetGuardedTermsRejection,
  sawGuardedTermsRejection,
  subscribeLegalAcceptanceRecheck,
} from "./legalAcceptanceRecheck";
import { useRuntimeLegalDocument } from "./useRuntimeLegalDocument";

type GateState =
  | { kind: "loading" }
  | { kind: "error" }
  | { kind: "ready"; status: TermsAcceptanceStatus };

export function LegalReacceptanceGate({ children }: PropsWithChildren) {
  const { isAuthed } = useAuthGuardSession();
  const backendAcceptanceEnabled =
    getMobileEnv().accountDataSource === "backend";
  const session = useMobileSessionSnapshot();
  const queryClient = useQueryClient();
  const router = useRouter();
  const pathname = usePathname() ?? "/";
  const [state, setState] = useState<GateState>({ kind: "loading" });
  const [generation, setGeneration] = useState(0);
  const [accepting, setAccepting] = useState(false);
  const [logoutPending, setLogoutPending] = useState(false);
  const [logoutError, setLogoutError] = useState(false);
  const [api, setApi] = useState<LegalAcceptanceApi | null>(null);
  const termsDocument = useRuntimeLegalDocument("terms-of-service");
  const sessionIdentity = `${session?._id ?? ""}:${session?.access_token ?? ""}`;

  const retry = useCallback(() => setGeneration((value) => value + 1), []);
  const logout = useCallback(async () => {
    if (logoutPending) return;
    setLogoutError(false);
    setLogoutPending(true);
    try {
      const accessToken =
        typeof session?.access_token === "string"
          ? session.access_token
          : undefined;
      const cleared = accessToken
        ? await clearMobileAppSession({ expectedAccessToken: accessToken })
        : await clearMobileAppSession();
      if (cleared === false) return;
    } catch (error) {
      captureHandledException(error, {
        feature: "legal-reacceptance",
        step: "logout-session-clear",
      });
      if (!didClearAuthoritativeMobileSession(error)) {
        setLogoutError(true);
        return;
      }
    } finally {
      setLogoutPending(false);
    }
    queryClient.clear();
    resetObservabilityIdentity();
    router.replace("/login" as never);
  }, [logoutPending, queryClient, router, session?.access_token]);

  useEffect(() => {
    if (!isAuthed || !backendAcceptanceEnabled) return;
    const interval = setInterval(retry, 60_000);
    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState === "active") retry();
    });
    // #1359 — the 60s poll and the AppState hook are both guesses about when a
    // new Terms version landed; the API knows for certain, and says so with a
    // 428. Subscribing here turns that answer into an immediate re-check, which
    // is what closes the window where the mint refuses a member the gate still
    // believes is current. Matters most on Expo web, where the AppState
    // transition above does not fire the way it does on native and the poll is
    // otherwise the only recovery.
    const unsubscribeRecheck = subscribeLegalAcceptanceRecheck(retry);
    return () => {
      clearInterval(interval);
      subscription.remove();
      unsubscribeRecheck();
    };
  }, [backendAcceptanceEnabled, isAuthed, retry]);

  useEffect(() => {
    if (!isAuthed || !backendAcceptanceEnabled) {
      setApi(null);
      setState({
        kind: "ready",
        status: {
          accepted: null,
          current: null,
          grandfathered: false,
          required: false,
        },
      });
      return;
    }
    let active = true;
    setState({ kind: "loading" });
    void (async () => {
      const client = await getSharedMobileApiClient(getMobileEnv().apiUrl);
      if (!client) throw new Error("Authenticated API client is unavailable.");
      const status = await fetchTermsAcceptanceStatus(client);
      if (active) {
        setApi(client);
        setState({ kind: "ready", status });
      }
    })().catch(() => {
      if (active) setState({ kind: "error" });
    });
    return () => {
      active = false;
    };
  }, [backendAcceptanceEnabled, generation, isAuthed, sessionIdentity]);

  // The allowlist keeps legal documents, account deletion, and the member's own
  // money reachable while re-acceptance is pending — nobody gets trapped or
  // locked out of their balance. That stands.
  //
  // #1359 follow-up: it also hid the requirement. A member who tapped a guarded
  // action on /withdraw got a 428, the client re-checked, the gate agreed
  // acceptance was required — and then rendered nothing, because the path was
  // allowlisted. The remedy existed and was invisible. Browsing an allowlisted
  // path still bypasses; having had a guarded request actually refused does not.
  if (
    !isAuthed ||
    !backendAcceptanceEnabled ||
    (isLegalReacceptanceAllowedPath(pathname) && !sawGuardedTermsRejection())
  )
    return <>{children}</>;
  if (state.kind === "loading") {
    return (
      <CustomerRouteState title="Checking current terms" variant="loading" />
    );
  }
  if (state.kind === "error") {
    return (
      <CustomerRouteState
        action={{ label: "Try again", onPress: retry }}
        body="We could not verify your legal acceptance. Your account remains protected until the check succeeds."
        title="Acceptance check unavailable"
        variant="offline"
      />
    );
  }
  if (!state.status.required) return <>{children}</>;

  const current = state.status.current;
  if (!current) return null;
  const canAccept = canAcceptTermsRevision(
    state.status,
    termsDocument.document,
  );
  return (
    <RequiredAcceptance
      accepting={accepting}
      canAccept={canAccept}
      effectiveAt={current.effectiveAt}
      onAccept={() => {
        if (!api || accepting || !canAccept) return;
        setAccepting(true);
        void acceptCurrentTerms(api, {
          contentSha256: current.contentSha256,
          version: current.version,
        })
          .then((status) => {
            // Clear the guarded-rejection latch: the refusal that set it is
            // resolved, so an allowlisted path goes back to being browsable
            // rather than staying latched shut for the rest of the session.
            resetGuardedTermsRejection();
            setState({ kind: "ready", status });
          })
          .catch(() => setState({ kind: "error" }))
          .finally(() => setAccepting(false));
      }}
      logoutError={logoutError}
      logoutPending={logoutPending}
      onLogout={logout}
      version={current.version}
    />
  );
}

function RequiredAcceptance({
  accepting,
  canAccept,
  effectiveAt,
  onAccept,
  logoutError,
  logoutPending,
  onLogout,
  version,
}: {
  accepting: boolean;
  canAccept: boolean;
  effectiveAt: string;
  onAccept(): void;
  logoutError: boolean;
  logoutPending: boolean;
  onLogout(): void;
  version: string;
}) {
  const styles = useThemedStyles(createStyles);
  return (
    <View
      accessibilityViewIsModal
      style={styles.viewport}
      testID="legal-reacceptance-gate"
    >
      <View accessibilityRole="alert" style={styles.card}>
        <Text style={styles.title}>Review updated Terms of Service</Text>
        <Text style={styles.body}>
          {`Terms version ${version}, effective ${effectiveAt}, requires your acceptance before you continue.`}
        </Text>
        <View style={styles.links}>
          <Link href="/terms-of-service" style={styles.link}>
            Read Terms of Service
          </Link>
          <Link href="/privacy-notice" style={styles.link}>
            Read Privacy Notice
          </Link>
          <Link href="/legal" style={styles.link}>
            All legal documents
          </Link>
        </View>
        {!canAccept ? (
          <Text accessibilityRole="alert" style={styles.warning}>
            The exact updated document is still loading. Connect to the internet
            and review it before accepting.
          </Text>
        ) : null}
        <Pressable
          accessibilityRole="button"
          disabled={accepting || !canAccept}
          onPress={onAccept}
          style={[
            styles.button,
            accepting || !canAccept ? styles.buttonDisabled : null,
          ]}
        >
          <Text style={styles.buttonText}>
            {accepting ? "Recording acceptance…" : "Accept and continue"}
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          disabled={logoutPending}
          onPress={onLogout}
          style={styles.logoutButton}
        >
          <Text style={styles.logoutText}>
            {logoutPending ? "Signing out…" : "Log out"}
          </Text>
        </Pressable>
        {logoutError ? (
          <Text accessibilityRole="alert" style={styles.warning}>
            We could not safely clear this session. Please try again.
          </Text>
        ) : null}
      </View>
    </View>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    body: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
      lineHeight: 23,
      marginTop: spacing.md,
    },
    button: {
      alignItems: "center",
      backgroundColor: colors.primary,
      borderRadius: radii.md,
      marginTop: spacing.xl,
      padding: spacing.md,
    },
    buttonDisabled: { opacity: 0.6 },
    buttonText: {
      color: colors.white,
      fontFamily: typography.family,
      fontSize: 16,
      fontWeight: "700",
    },
    card: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: radii.lg,
      borderWidth: 1,
      maxWidth: 560,
      padding: spacing.xl,
      width: "100%",
    },
    link: {
      color: colors.link,
      fontFamily: typography.family,
      fontSize: 15,
      textDecorationLine: "underline",
    },
    links: { gap: spacing.md, marginTop: spacing.xl },
    logoutButton: { alignItems: "center", marginTop: spacing.md, padding: spacing.sm },
    logoutText: {
      color: colors.link,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "600",
    },
    title: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 24,
      fontWeight: "700",
    },
    viewport: {
      alignItems: "center",
      backgroundColor: colors.background,
      flex: 1,
      justifyContent: "center",
      padding: spacing.lg,
    },
    warning: {
      color: colors.danger,
      fontFamily: typography.family,
      fontSize: 14,
      lineHeight: 21,
      marginTop: spacing.lg,
    },
  });
}
