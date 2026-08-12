import { getOrCreateConsentId } from "@mobile/pdpa/cookieConsentStorage";

export const PDPA_CONSENT_ID_HEADER = "X-PDPA-Consent-ID";
const MAX_CONSENT_ID_LENGTH = 200;
const CONSENT_ID_READ_TIMEOUT_MS = 500;

export type ConsentIdReader = () => Promise<string | null | undefined>;

/**
 * Resolve the per-install consent header without making authentication depend
 * on local storage availability. The API validates the same 200-character
 * boundary before Mongo; blank or oversized values fail closed to no header.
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
    if (!consentId || consentId.length > MAX_CONSENT_ID_LENGTH) {
      return {};
    }
    return { [PDPA_CONSENT_ID_HEADER]: consentId };
  } catch {
    return {};
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}
