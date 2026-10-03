import { buildLoginRedirectWithCallback } from "@mobile/auth/routeGuard";

/**
 * #2587 — founder decision 2026-10-03: GoGoLink paste-to-resolve requires
 * sign-in.
 *
 * POST /golink/preview becomes member-only once the API flag
 * GOLINK_PREVIEW_REQUIRE_SIGNIN is on, so a guest's paste would only earn a
 * 401. Every paste entry point (the GoGoLink sheet in both presentations, and
 * the Home hero banner) asks this one function before it opens a result: a
 * guest is sent to sign-in and comes back to GoGoLink, where the link is still
 * on the clipboard. A member resolves exactly as before.
 *
 * Fixtures mode never calls the API (the result is the demo product), so it is
 * left alone, matching the Shop Now handlers' own `!live` check.
 */
export const GOLINK_SIGN_IN_PROMPT = "Sign in to check this link for cashback.";

const GOLINK_SIGN_IN_CALLBACK_PATH = "/golink";

/**
 * The sign-in route for a paste that may not resolve yet, or null to resolve.
 *
 * `ready` is `useAuthGuardSession().ready`. On native the session is read
 * asynchronously and `isAuthed` is false until that read settles, so only a
 * settled `!isAuthed` is a guest. Before then the paste resolves as it does
 * today, rather than sending a member to sign-in; with the API flag on, a
 * guest in that moment gets a 401 and the client resolver's fallback.
 */
export function goLinkPasteSignInRoute({
  isAuthed,
  live,
  ready,
}: {
  isAuthed: boolean;
  live: boolean;
  ready: boolean;
}): string | null {
  if (!live || !ready || isAuthed) {
    return null;
  }
  return buildLoginRedirectWithCallback(GOLINK_SIGN_IN_CALLBACK_PATH);
}
