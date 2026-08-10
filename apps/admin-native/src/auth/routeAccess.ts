/**
 * Which routes an unauthenticated app may render.
 *
 * Every screen was reachable without a session. The api client fails closed, so
 * nothing leaked and no write landed — but a fee editor still rendered, and its
 * confirmation would have read "Change Withdrawal fee (THB) from unset to 25"
 * because the load had failed. An operator would reasonably read "unset" as the
 * current value.
 *
 * Failing closed at the API is the last line, not the only one.
 */

/** Reachable signed out: the directory, and the way to sign in. */
export const PUBLIC_ROUTES = new Set(["/", "/sign-in"]);

export type SessionStatus = "loading" | "signed-out" | "signed-in";

export type RouteAccess =
  | { allow: true }
  | { allow: false; redirectTo: "/" | "/sign-in" }
  | { allow: false; redirectTo: null };

export function resolveRouteAccess(
  status: SessionStatus,
  pathname: string,
): RouteAccess {
  // Do not let a second operator replace SecureStore while an authenticated
  // screen still holds a confirmation staged by the first identity.
  if (pathname === "/sign-in" && status === "signed-in") {
    return { allow: false, redirectTo: "/" };
  }
  if (PUBLIC_ROUTES.has(pathname)) return { allow: true };

  // Never redirect while the store is still being read. Doing so bounces an
  // operator with a valid session to sign-in on every cold start, and they
  // learn to re-enter a password the app did not need.
  if (status === "loading") return { allow: false, redirectTo: null };

  return status === "signed-in"
    ? { allow: true }
    : { allow: false, redirectTo: "/sign-in" };
}
