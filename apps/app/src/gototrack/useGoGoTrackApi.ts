import { useEffect, useMemo, useRef, useState } from "react";

import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import {
  resolveMobileSessionAccountScope,
  resolveMobileSessionIdentity,
  type MobileSessionIdentity,
} from "@mobile/auth/session";
import { hasUsableMobileSessionToken } from "@mobile/auth/sessionValidity";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { getMobileEnv } from "@mobile/config/env";

import { createGoGoTrackApi } from "./api";
import { syncGoGoTrackPromptCoordinatorAccountScope } from "./promptCoordinatorInstance";

type GoGoTrackApi = ReturnType<typeof createGoGoTrackApi>;

/**
 * Builds the authed GoGoTrack api from the shared mobile api client. Resolves to
 * `null` when no session store is available on this platform (web / render
 * tests), when the app is not on `accountDataSource=backend` (fixtures demo
 * sessions must never hit the live API — a 401 would force-logout the user),
 * or when there is no usable backend JWT (PH-0.2 — stops /gototrack/settings
 * ingestion storms from the root background-prompt bridge).
 * GoGoTrack read-only screens fall back to defaults instead of crashing.
 * The client re-reads the session per request, so no refresh wiring.
 */
export function useGoGoTrackApi(enabled = true): GoGoTrackApi | null {
  const session = useMobileSessionSnapshot();
  const env = useMemo(() => getMobileEnv(), []);
  const accessToken =
    typeof session?.access_token === "string" ? session.access_token : null;
  const accountId = typeof session?._id === "string" ? session._id : null;
  const requestIdentity = useMemo(
    () => resolveMobileSessionIdentity(session),
    [accessToken, accountId],
  );
  const accountScope = useMemo(
    () => resolveMobileSessionAccountScope(requestIdentity),
    [requestIdentity],
  );
  const hasBackendJwt =
    env.accountDataSource === "backend" &&
    hasUsableMobileSessionToken(session, "backend");
  const effectivelyEnabled =
    enabled && hasBackendJwt && requestIdentity !== null && accountScope !== null;
  const [apiState, setApiState] = useState<{
    api: GoGoTrackApi;
    identity: MobileSessionIdentity;
  } | null>(null);
  const previouslyObservedAccountScope = useRef<string | null | undefined>(
    undefined,
  );

  useEffect(() => {
    let active = true;

    // Every mounted live GoGoTrack consumer observes the same account scope.
    // Ignore the hook's initial null snapshot so a newly mounted screen cannot
    // dismiss an existing prompt before SecureStore hydration completes.
    if (hasBackendJwt && accountScope) {
      syncGoGoTrackPromptCoordinatorAccountScope(accountScope);
      previouslyObservedAccountScope.current = accountScope;
    } else if (previouslyObservedAccountScope.current) {
      syncGoGoTrackPromptCoordinatorAccountScope(null);
      previouslyObservedAccountScope.current = null;
    }

    if (!effectivelyEnabled) {
      setApiState(null);
      return () => {
        active = false;
      };
    }

    void (async () => {
      try {
        if (env.accountDataSource !== "backend") {
          if (active) {
            setApiState(null);
          }
          return;
        }

        const client = await getSharedMobileApiClient(env.apiUrl);
        if (active) {
          setApiState(
            client && requestIdentity
              ? {
                  api: createGoGoTrackApi(client, requestIdentity),
                  identity: requestIdentity,
                }
              : null,
          );
        }
      } catch {
        // Off-device / no session store: stay null (read-only UI).
        if (active) {
          setApiState(null);
        }
      }
    })();

    return () => {
      active = false;
    };
  }, [
    accountScope,
    effectivelyEnabled,
    env.accountDataSource,
    env.apiUrl,
    hasBackendJwt,
    requestIdentity,
  ]);

  // Effects run after render. Drop an API from the previous exact session
  // immediately during the A -> B/token-change render instead of exposing it
  // for one frame while the replacement wrapper is being built.
  if (
    !effectivelyEnabled ||
    !requestIdentity ||
    !apiState ||
    apiState.identity.accessToken !== requestIdentity.accessToken ||
    apiState.identity.accountId !== requestIdentity.accountId
  ) {
    return null;
  }

  return apiState.api;
}
