import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useMemo, useState } from "react";
import { Platform } from "react-native";

import { clearMobileAppSession } from "@mobile/auth/session";
import { getSharedSessionStore } from "@mobile/auth/sharedSessionStore";
import { hasUsableMobileSessionToken } from "@mobile/auth/sessionValidity";
import {
  buildLearnSsoReturnUrl,
  isValidLearnSsoAuthorizeResponse,
  normalizeLearnLocale,
  parseLearnSsoRequest,
  parseLearnSsoLogoutRequest,
  resolveLearnSsoLogoutReturn,
  savePendingLearnSsoRequest,
  takePendingLearnSsoRequest,
  type LearnSsoAuthorizeResponse,
  type LearnSsoRequest,
  type LearnSsoLogoutResponse,
} from "@mobile/auth/learnSso";
import { ApiError } from "@mobile/api/client";
import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import { CustomerRouteState } from "@mobile/components/CustomerRouteState";
import { getMobileEnv } from "@mobile/config/env";
import { useCopy } from "@mobile/i18n/useCopy";
import { captureHandledException } from "@mobile/observability/client";

type HandoffState = "pending" | "error";

export function CustomerLearnSsoScreen() {
  const params = useLocalSearchParams<{
    action?: string | string[];
    codeChallenge?: string | string[];
    prompt?: string | string[];
    redirectUri?: string | string[];
    returnTo?: string | string[];
    state?: string | string[];
  }>();
  const router = useRouter();
  const tc = useCopy();
  const [handoffState, setHandoffState] = useState<HandoffState>("pending");
  const input = useMemo(
    () => ({
      action: first(params.action),
      codeChallenge: first(params.codeChallenge),
      prompt: first(params.prompt),
      redirectUri: first(params.redirectUri),
      returnTo: first(params.returnTo),
      state: first(params.state),
    }),
    [
      params.action,
      params.codeChallenge,
      params.prompt,
      params.redirectUri,
      params.returnTo,
      params.state,
    ],
  );

  useEffect(() => {
    let cancelled = false;

    async function handoff() {
      if (Platform.OS !== "web" || typeof window === "undefined") {
        setHandoffState("error");
        return;
      }

      if (input.action === "logout") {
        const logoutRequest = parseLearnSsoLogoutRequest(input);
        if (!logoutRequest) {
          setHandoffState("error");
          return;
        }
        // Learn already destroyed its session before redirecting here, so a
        // failed consume still ends with the customer back on the validated
        // returnTo rather than the "Connection failed" dead end. The failure is
        // reported, not swallowed.
        const returnTo = await resolveLearnSsoLogoutReturn({
          clearSession: clearMobileAppSession,
          consume: async (request) => {
            const env = getMobileEnv();
            const client = await getSharedMobileApiClient(env.apiUrl);
            if (!client) throw new Error("Session store unavailable");
            return client.post<LearnSsoLogoutResponse>(
              "/auth/learn-sso/logout/consume",
              request,
            );
          },
          onFailure: (error) =>
            captureHandledException(error, {
              feature: "learn-sso",
              step: "logout-consume",
            }),
          request: logoutRequest,
        });
        if (cancelled) return;
        window.location.replace(returnTo);
        return;
      }

      const request =
        parseLearnSsoRequest(input) ?? takePendingLearnSsoRequest();
      if (!request) {
        setHandoffState("error");
        return;
      }

      const env = getMobileEnv();
      const sessionStore = await getSharedSessionStore();
      const session = await sessionStore?.getSession();
      const hasSession = hasUsableMobileSessionToken(
        session,
        env.accountDataSource,
      );

      if (!hasSession) {
        if (request.promptLogin) {
          savePendingLearnSsoRequest(request);
          router.replace("/login?callbackUrl=%2Flearn-sso" as never);
          return;
        }
        window.location.replace(
          buildLearnSsoReturnUrl(request, { kind: "guest" }),
        );
        return;
      }

      try {
        const client = await getSharedMobileApiClient(env.apiUrl);
        if (!client) throw new Error("Session store unavailable");
        const response = await client.post<LearnSsoAuthorizeResponse>(
          "/auth/learn-sso/authorize",
          buildAuthorizeBody(request, session),
        );
        if (!isValidLearnSsoAuthorizeResponse(response, request)) {
          throw new Error("Invalid Learn SSO authorization response");
        }

        if (cancelled) return;
        window.location.replace(
          buildLearnSsoReturnUrl(request, { kind: "success", response }),
        );
      } catch (error) {
        if (cancelled) return;
        if (error instanceof ApiError && error.status === 401) {
          if (request.promptLogin) {
            savePendingLearnSsoRequest(request);
            router.replace("/login?callbackUrl=%2Flearn-sso" as never);
            return;
          }
          window.location.replace(
            buildLearnSsoReturnUrl(request, { kind: "guest" }),
          );
          return;
        }
        setHandoffState("error");
      }
    }

    void handoff();
    return () => {
      cancelled = true;
    };
  }, [input, router]);

  return (
    <CustomerRouteState
      action={
        handoffState === "error"
          ? { href: "/", label: tc("Return to GoGoCash") }
          : undefined
      }
      body={
        handoffState === "error"
          ? tc("We couldn't connect Learn Center. Please return and try again.")
          : tc("Securely connecting your GoGoCash account to Learn Center.")
      }
      title={
        handoffState === "error"
          ? tc("Connection failed")
          : tc("Connecting Learn Center")
      }
      variant={handoffState === "error" ? "error" : "loading"}
    />
  );
}

function buildAuthorizeBody(
  request: LearnSsoRequest,
  session: Record<string, unknown> | null | undefined,
) {
  const locale =
    typeof navigator !== "undefined"
      ? normalizeLearnLocale(navigator.language)
      : "en";
  const region =
    typeof session?.region === "string" ? session.region : undefined;
  return {
    state: request.state,
    codeChallenge: request.codeChallenge,
    redirectUri: request.redirectUri,
    ...(locale ? { locale } : {}),
    ...(region ? { region } : {}),
  };
}

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}
