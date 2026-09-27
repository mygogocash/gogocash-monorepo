import {
  parseSupportContextParam,
  type SupportDeepLinkContext,
} from "@mobile/chat/supportChatLinks";

/*
 * A signed-out member who opens `/wallet/support?context=<kind>:<id>` goes
 * through login first. The record id must not ride in `/login?callbackUrl=`:
 * web analytics, PostHog Logs' `url.full`, GA4's `page_location` and the LINE
 * Login `redirect_uri` all see that URL. So the route holds the context here
 * and the thread picks it up after login (in-app support chat plan §8.2, S13).
 *
 * Memory first; on web also this tab's `sessionStorage`, because LINE Login
 * leaves the page. Held for 15 minutes, and cleared once the thread has
 * handled it or a later signed-out landing carries no context. The API still
 * checks the record is the signed-in member's own before a card pins.
 */

const STORAGE_KEY = "gogocash.support_chat.held_context";
const HOLD_MS = 15 * 60_000;

type HeldContext = { readonly context: SupportDeepLinkContext; readonly expiresAt: number };

let held: HeldContext | null = null;

function tabStorage(): Pick<Storage, "getItem" | "setItem" | "removeItem"> | null {
  try {
    return typeof window !== "undefined" ? (window.sessionStorage ?? null) : null;
  } catch {
    return null;
  }
}

function readStored(now: number): HeldContext | null {
  try {
    const raw = tabStorage()?.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { context?: unknown; expiresAt?: unknown } | null;
    const context = parseSupportContextParam(parsed?.context);
    const expiresAt = parsed?.expiresAt;
    if (!context || typeof expiresAt !== "number" || expiresAt > now + HOLD_MS) return null;
    return { context, expiresAt };
  } catch {
    return null;
  }
}

/** Hold the landing's context for the login round trip; `null` drops any held one. */
export function holdSupportContextForLogin(
  context: SupportDeepLinkContext | null,
  now: number = Date.now(),
): void {
  if (!context) {
    clearHeldSupportContext();
    return;
  }
  held = { context, expiresAt: now + HOLD_MS };
  try {
    tabStorage()?.setItem(
      STORAGE_KEY,
      JSON.stringify({ context: `${context.type}:${context.ref_id}`, expiresAt: held.expiresAt }),
    );
  } catch {
    // Memory still holds it (native, or storage blocked).
  }
}

/** The held context, or null when none is held or it has expired. */
export function heldSupportContext(now: number = Date.now()): SupportDeepLinkContext | null {
  const current = held ?? readStored(now);
  if (!current) return null;
  if (current.expiresAt <= now) {
    clearHeldSupportContext();
    return null;
  }
  return current.context;
}

export function clearHeldSupportContext(): void {
  held = null;
  try {
    tabStorage()?.removeItem(STORAGE_KEY);
  } catch {
    // Nothing stored.
  }
}
