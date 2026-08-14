/**
 * The bounded, validated consent-id read, and the only copy of its rules.
 *
 * Deliberately dependency-free. This used to live inside
 * `readPdpaConsentHeaders`, which imports `cookieConsentStorage` for its default
 * reader — and that reaches `pdpa/api`, so `api/client.ts` could not borrow the
 * rules without taking on the whole consent-storage graph. It hand-rolled its
 * own read instead and inherited none of them: no timeout, no validation, and no
 * catch on the request path. A hung SecureStore hung every authenticated
 * request, a rejecting reader rejected it, and an id carrying CRLF went out as a
 * header.
 *
 * Keeping this module import-free is what lets both callers share one
 * implementation, so the app can never again enforce the consent contract in two
 * places that disagree.
 */

export const PDPA_CONSENT_ID_HEADER = "X-PDPA-Consent-ID";

/**
 * The API validates the same boundary before Mongo. Moving it in either
 * direction is invisible at runtime: widen it and the API rejects a header the
 * app happily sends, narrow it and the app drops one the API would have taken.
 */
const MAX_CONSENT_ID_LENGTH = 200;

/**
 * Authentication must not wait on local storage. Anything slower than this is
 * treated as absent rather than allowed to delay the request behind it.
 */
const CONSENT_ID_READ_TIMEOUT_MS = 500;

/**
 * Consent ids are opaque but must stay safe to serialize into an HTTP header.
 * The alphabet is backward-compatible with legacy install ids while rejecting
 * whitespace, control characters, Unicode, and header delimiters — CR and LF
 * above all, since a stored id is attacker-influencable data reaching a header.
 */
const CONSENT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;

export type ConsentIdReader = () => Promise<string | null | undefined>;

/**
 * Resolve a header-safe consent id, or null.
 *
 * Fails closed in every direction — absent reader, blank value, oversized value,
 * unsafe charset, rejection, or a read slower than the budget all yield null.
 * Callers may therefore treat null as "send no consent header" and never as an
 * error worth propagating.
 *
 * The reader is optional because `api/client.ts` is constructed with an optional
 * one and must send nothing at all when none is wired. Callers that want the
 * per-install default should go through `readPdpaConsentHeaders`.
 */
export async function readValidatedConsentId(
  getConsentId?: ConsentIdReader,
): Promise<string | null> {
  if (!getConsentId) {
    return null;
  }

  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const consentId =
      (
        await Promise.race([
          getConsentId(),
          new Promise<null>((resolve) => {
            timeout = setTimeout(resolve, CONSENT_ID_READ_TIMEOUT_MS, null);
          }),
        ])
      )?.trim() ?? "";
    if (
      !consentId ||
      consentId.length > MAX_CONSENT_ID_LENGTH ||
      !CONSENT_ID_RE.test(consentId)
    ) {
      return null;
    }
    return consentId;
  } catch {
    return null;
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}
