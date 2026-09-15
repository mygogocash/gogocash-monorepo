import type { ReferralInviteLinkShape } from "@mobile/auth/pendingReferral";

/**
 * Tell our own backend that an invite link was really opened (#2739).
 *
 * A fire-and-forget beacon, sent from the capture step because that is the true
 * landing moment. The server cannot work this out for itself: the card read it
 * used to count re-fires from persisted state on every auth-screen mount, and
 * `liff_state` never survives to it in any recognisable form.
 *
 * Carries the code, unlike the analytics event beside it, because joining an
 * open to a later signup is the whole reason the row exists. That is a write to
 * our own database rather than a third-party, consent-gated event — a different
 * system with different rules (#2248).
 */
export type ReportReferralLinkOpenInput = {
  apiUrl: string | null | undefined;
  linkShape: ReferralInviteLinkShape;
  value: string;
  fetchImpl?: typeof fetch;
};

export function reportReferralLinkOpen({
  apiUrl,
  linkShape,
  value,
  fetchImpl,
}: ReportReferralLinkOpenInput): void {
  const base = typeof apiUrl === "string" ? apiUrl.replace(/\/+$/, "") : "";
  const code = value.trim();
  // Fixtures mode and a malformed capture both land here; neither is worth a
  // request, and neither is worth an error on a landing page.
  if (!base || !code) return;

  const send = fetchImpl ?? globalThis.fetch;
  if (typeof send !== "function") return;

  // Deliberately not awaited: the member is mid-landing, and nothing they see
  // depends on this. `catch` is still attached — an unhandled rejection would
  // surface in the very error reporting this is meant to stay out of.
  void Promise.resolve(
    send(`${base}/user/referral-link-open`, {
      body: JSON.stringify({ link_shape: linkShape, value: code }),
      headers: { "Content-Type": "application/json" },
      method: "POST",
    }),
  ).catch(() => {
    // A lost funnel row. There is nothing a landing page can do about it.
  });
}
