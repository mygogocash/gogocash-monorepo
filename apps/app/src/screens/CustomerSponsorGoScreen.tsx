import { useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";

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
import { getMobileEnv } from "@mobile/config/env";
import { GoGoTrackOpeningGuide } from "@mobile/screens/guide/gototrack/GoGoTrackOpeningGuide";

/**
 * Customer hop for `api…/go/{code}` (#2464 / #2465). Guest → pending intent +
 * login-then-mint. Authed → JSON resolve + openTrackedDestination (Week A mint
 * on API). Mint fail stays recoverable — never opens a raw merchant URL.
 *
 * Look: drawing A (#3671) — shared GoGoTrack opening frame (Thai/VI words).
 */
export function CustomerSponsorGoScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ code?: string | string[] }>();
  const raw = params.code;
  const code = (Array.isArray(raw) ? raw[0] : raw)?.trim() || "";
  const { isAuthed, ready: authReady } = useAuthGuardSession();
  const session = useMobileSessionSnapshot();
  const env = getMobileEnv();
  const hasIdentity = hasUsableMobileSessionToken(session, env.accountDataSource);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const startedRef = useRef(false);

  const runResolve = useCallback(async () => {
    setBusy(true);
    setFailed(false);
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
        setFailed(true);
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
        setFailed(true);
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
  }, [code, router]);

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

  if (failed) {
    return (
      <GoGoTrackOpeningGuide
        view={{
          state: "failed",
          busy,
          onRetry: () => {
            void runResolve();
          },
          onBackToQuest: () => router.replace("/quest" as never),
        }}
      />
    );
  }

  return <GoGoTrackOpeningGuide view={{ state: "opening" }} />;
}
