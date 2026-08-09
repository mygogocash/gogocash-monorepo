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
import { createContext, useContext } from "react";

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
  return (
    <AdminSessionContext.Provider value={session}>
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
