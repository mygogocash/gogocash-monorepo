/**
 * Session state for the admin app shell.
 *
 * Deliberately holds only what the UI needs to route: whether a session exists,
 * and the signed-in identity. The access token is NEVER exposed through this
 * hook — it stays inside the api client, so there is exactly one code path that
 * can attach it and no component can accidentally log or prop-drill it.
 */

import { useCallback, useEffect, useMemo, useState } from "react";

import { getSharedAdminApiClient } from "@admin/api/sharedClient";
import type { AdminApiClient } from "@admin/api/client";
import { resolveAdminSessionStore } from "@admin/auth/adminSessionStore";
import { Platform } from "react-native";

export type AdminIdentity = {
  _id: string;
  role: string;
  /**
   * Server-reported, re-read on every refresh. Absent MEANS NO — a client that
   * never heard an explicit yes does not write.
   */
  writesEnabled: boolean;
};

export type AdminSessionState =
  | { status: "loading" }
  | { status: "signed-out"; error?: string }
  | { status: "signed-in"; identity: AdminIdentity };

export type UseAdminSession = {
  state: AdminSessionState;
  signIn(email: string, password: string): Promise<void>;
  signOut(): Promise<void>;
};

type Deps = {
  /** Injected in tests; production resolves the memoised shared client. */
  getClient?: () => Promise<AdminApiClient>;
  /** Reads any persisted session on mount. Defaults to the secure store. */
  readIdentity?: () => Promise<AdminIdentity | null>;
};

/**
 * Restore a stored session on launch.
 *
 * This had NO production default: `deps.readIdentity ? … : null` meant nothing
 * ever read the store outside tests, so an operator signed in, closed the app,
 * and reopened it signed out — with a perfectly valid refresh token sitting in
 * the keychain. The hook reported the truth about what it had read, which was
 * nothing.
 */
async function readStoredIdentity(): Promise<AdminIdentity | null> {
  const store = await resolveAdminSessionStore({
    platformOS: Platform.OS,
    loadSecureStore: () => import("expo-secure-store"),
  });
  const session = await store.read();
  if (!session?._id) return null;
  return {
    _id: session._id,
    role: session.role,
    writesEnabled: session.writes_enabled === true,
  };
}

export function useAdminSession(deps: Deps = {}): UseAdminSession {
  const getClient = deps.getClient ?? getSharedAdminApiClient;
  const [state, setState] = useState<AdminSessionState>({ status: "loading" });

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const identity = await (deps.readIdentity ?? readStoredIdentity)();
        if (cancelled) return;
        setState(
          identity
            ? { status: "signed-in", identity }
            : { status: "signed-out" },
        );
      } catch {
        // A store that cannot be read is a signed-out app, not a crashed one.
        // On web the store deliberately throws — that path must land here.
        if (!cancelled) setState({ status: "signed-out" });
      }
    })();
    return () => {
      cancelled = true;
    };
    // deps.readIdentity is a stable injection point, not reactive state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const signIn = useCallback(
    async (email: string, password: string) => {
      setState({ status: "loading" });
      try {
        const client = await getClient();
        const session = await client.login(email, password);
        setState({
          status: "signed-in",
          identity: {
            _id: session._id,
            role: session.role,
            writesEnabled: session.writes_enabled === true,
          },
        });
      } catch (error) {
        setState({
          status: "signed-out",
          // The API already collapses every credential failure to one message,
          // so surfacing it does not leak whether the account exists.
          error: error instanceof Error ? error.message : "Sign-in failed.",
        });
      }
    },
    [getClient],
  );

  const signOut = useCallback(async () => {
    try {
      const client = await getClient();
      await client.logout();
    } finally {
      // Sign-out must succeed locally even if resolving the client fails —
      // an operator who taps sign out must never be left holding a session.
      setState({ status: "signed-out" });
    }
  }, [getClient]);

  return useMemo(() => ({ state, signIn, signOut }), [state, signIn, signOut]);
}
