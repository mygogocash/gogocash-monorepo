/**
 * One session, shared.
 *
 * useAdminSession holds its state in useState, so every call site got its OWN
 * copy. That was harmless while only the profile screen used it, and became a
 * bug the moment a route gate did: sign-in.tsx signed in and updated ITS
 * instance, while the gate in _layout.tsx held a different instance that still
 * said signed-out. The operator signed in successfully and the app kept
 * redirecting them back to sign-in — with a valid session sitting in the
 * keychain, which is the confusing version of broken.
 *
 * The hook is unchanged and still the state engine. This puts exactly one
 * instance of it above the router so every consumer sees the same session.
 */
import { useQueryClient } from "@tanstack/react-query";
import {
  createContext,
  useContext,
  useCallback,
  useEffect,
  useMemo,
  useRef,
} from "react";

import {
  type UseAdminSession,
  useAdminSession,
} from "@admin/auth/useAdminSession";

const AdminSessionContext = createContext<UseAdminSession | null>(null);

export function AdminSessionProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = useAdminSession();
  const queryClient = useQueryClient();
  const previousIdentityId = useRef<string | null>(null);

  useEffect(() => {
    // Keep the last authenticated id through the transient `loading` state so
    // signing in as B after A is detectable. Automatic refresh invalidation,
    // restore failure and remote revocation publish signed-out without calling
    // the explicit signOut wrapper below, so cache isolation belongs here.
    if (session.state.status === "loading") return;
    if (session.state.status === "signed-out") {
      queryClient.clear();
      previousIdentityId.current = null;
      return;
    }
    if (
      previousIdentityId.current !== null &&
      previousIdentityId.current !== session.state.identity._id
    ) {
      queryClient.clear();
    }
    previousIdentityId.current = session.state.identity._id;
  }, [queryClient, session.state]);

  /**
   * Sign-out must forget the data too, not just the token.
   *
   * Five screens read through React Query — dashboard, executive, partners,
   * partner detail, catalogue overview. Clearing the store stops NEW requests
   * succeeding, but cached entries render straight from memory without one. On
   * a shared ops device the next operator would open the dashboard and see the
   * previous operator's figures, fetched under a session that no longer exists.
   */
  const signOut = useCallback(async () => {
    try {
      await session.signOut();
    } finally {
      // In the finally: a sign-out that failed to reach the store is exactly
      // when stale data must not survive on screen.
      queryClient.clear();
    }
  }, [session, queryClient]);

  const value = useMemo(() => ({ ...session, signOut }), [session, signOut]);

  return (
    <AdminSessionContext.Provider value={value}>
      {children}
    </AdminSessionContext.Provider>
  );
}

/**
 * Throws rather than falling back to a fresh instance. A silent fallback would
 * reintroduce exactly the split-state bug this exists to remove, and it would
 * do it invisibly — the screen would work, and only the gate would disagree.
 */
export function useSharedAdminSession(): UseAdminSession {
  const value = useContext(AdminSessionContext);
  if (!value) {
    throw new Error(
      "useSharedAdminSession must be used inside <AdminSessionProvider>. " +
        "Calling useAdminSession directly creates a second session state that " +
        "the route gate cannot see.",
    );
  }
  return value;
}
