import { buildLoginRedirectWithCallback } from "@mobile/auth/routeGuard";

/**
 * #2587 — founder decision 2026-10-03: GoGoLink paste-to-resolve requires
 * sign-in.
 *
 * POST /golink/preview sits behind FirebaseAuthGuard, so a guest's paste would
 * only earn a 401. Every paste entry point (the GoGoLink sheet in both
 * presentations, and the Home hero banner) asks this one function before it
 * opens a result: a guest is sent to sign-in and comes back to GoGoLink, where
 * the link is still on the clipboard. A member resolves exactly as before.
 *
 * Fixtures mode never calls the API (the result is the demo product), so it is
 * left alone, matching the Shop Now handlers' own `!live` check.
 */
export const GOLINK_SIGN_IN_PROMPT = "Sign in to check this link for cashback.";

const GOLINK_SIGN_IN_CALLBACK_PATH = "/golink";

/** The sign-in route for a paste that may not resolve yet, or null to resolve. */
export function goLinkPasteSignInRoute({
  isAuthed,
  live,
}: {
  isAuthed: boolean;
  live: boolean;
}): string | null {
  if (!live || isAuthed) {
    return null;
  }
  return buildLoginRedirectWithCallback(GOLINK_SIGN_IN_CALLBACK_PATH);
}
