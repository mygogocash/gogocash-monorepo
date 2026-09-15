import { peekPendingReferralId } from "@mobile/auth/pendingReferral";
import { readPdpaConsentHeaders } from "@mobile/pdpa/consentHeaders";

/**
 * Tell our own backend how far an invited friend got.
 *
 * Everything after the landing, reported from the device because the server
 * structurally cannot see it: one request looks identical whether a consent
 * banner appeared or a sign-in button was tapped.
 *
 * It says only which invite and which step. Who this visitor is comes from the
 * install header the app already sends everywhere, and what they agreed to is
 * decided server-side from our own consent records — a claim about consent is
 * the one thing a public endpoint must not let a caller make about itself.
 *
 * A visit with no pending invitation reports nothing at all. Most people on the
 * log-in page did not arrive from an invite, and reporting their steps would
 * put strangers into a funnel they were never in.
 */

export type ReportReferralStepInput = {
  apiUrl: string | null | undefined;
  /** One of the API's client-reportable steps. */
  step: string;
  fetchImpl?: typeof fetch;
  /** Injectable for tests; production reads the stored pending invite. */
  getReferralId?: () => Promise<string | null>;
  /** Injectable for tests; production uses the app-wide consent read. */
  readHeaders?: () => Promise<Record<string, string>>;
};

export function reportReferralStep({
  apiUrl,
  step,
  fetchImpl,
  getReferralId = peekPendingReferralId,
  readHeaders = readPdpaConsentHeaders,
}: ReportReferralStepInput): void {
  const base = typeof apiUrl === "string" ? apiUrl.replace(/\/+$/, "") : "";
  if (!base || !step) return;

  const send = fetchImpl ?? globalThis.fetch;
  if (typeof send !== "function") return;

  // Deliberately not awaited: the friend is mid-flow, and nothing they see
  // depends on this. `catch` is still attached — an unhandled rejection would
  // surface in the very error reporting this is meant to stay out of.
  void Promise.resolve()
    .then(getReferralId)
    .then(async (referralId) => {
      const value = referralId?.trim();
      if (!value) return;

      // Blocked storage, a private window, a read that hangs: the step is still
      // worth reporting without an identity. Losing the thread costs one line
      // of funnel data; losing the row costs the whole step.
      const headers = await Promise.resolve()
        .then(readHeaders)
        .catch(() => ({}) as Record<string, string>);

      await send(`${base}/user/referral-step`, {
        body: JSON.stringify({ step, value }),
        headers: { "Content-Type": "application/json", ...headers },
        method: "POST",
      });
    })
    .catch(() => {
      // A lost funnel row. There is nothing a landing page can do about it.
    });
}
