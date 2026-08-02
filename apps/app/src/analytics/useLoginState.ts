import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";

export type LoginState = "authenticated" | "guest";

/**
 * Session-derived login_state for analytics super-properties.
 * Mirrors RouteAnalyticsTracker: token presence = authenticated.
 */
export function useLoginState(): LoginState {
  const session = useMobileSessionSnapshot();
  return session?.["access_token"] ? "authenticated" : "guest";
}
