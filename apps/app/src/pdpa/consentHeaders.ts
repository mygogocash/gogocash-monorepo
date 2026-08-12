import { getOrCreateConsentId } from "@mobile/pdpa/cookieConsentStorage";

export const PDPA_CONSENT_ID_HEADER = "X-PDPA-Consent-ID";
const MAX_CONSENT_ID_LENGTH = 200;
const CONSENT_ID_READ_TIMEOUT_MS = 500;
// Consent ids are opaque but must remain safe to serialize into an HTTP
// header. Keep the alphabet backward-compatible with legacy install ids while
// rejecting whitespace, control characters, Unicode, and header delimiters.
const CONSENT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;

export type ConsentIdReader = () => Promise<string | null | undefined>;

/**
 * Resolve the per-install consent header without making authentication depend
 * on local storage availability. The API validates the same 200-character
 * boundary before Mongo; malformed, blank, or oversized values fail closed to
 * no header so corrupted storage can never make authentication fail.
 */
export async function readPdpaConsentHeaders(
  getConsentId: ConsentIdReader = getOrCreateConsentId,
): Promise<Record<string, string>> {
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
      return {};
    }
    return { [PDPA_CONSENT_ID_HEADER]: consentId };
  } catch {
    return {};
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}
