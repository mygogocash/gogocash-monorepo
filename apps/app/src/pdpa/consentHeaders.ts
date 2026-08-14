import { getOrCreateConsentId } from "@mobile/pdpa/cookieConsentStorage";
import {
  PDPA_CONSENT_ID_HEADER,
  readValidatedConsentId,
  type ConsentIdReader,
} from "@mobile/pdpa/consentIdRead";

// Re-exported so the five auth transports and the account-link repair keep
// importing their consent contract from one place. The read itself lives in
// `consentIdRead` because `api/client.ts` needs the same rules and cannot take
// on this module's storage dependency.
export { PDPA_CONSENT_ID_HEADER };
export type { ConsentIdReader };

/**
 * Resolve the per-install consent header without making authentication depend
 * on local storage availability. Malformed, blank, oversized, slow, or throwing
 * reads all fail closed to no header, so corrupted storage can never make
 * authentication fail.
 *
 * The default reader is load-bearing, not decoration: the five auth transports
 * each forward an OPTIONAL `getConsentId` straight into this call, so an omitted
 * reader arrives as `undefined` and this default is what actually resolves the
 * id. Pinned by `__tests__/pdpa-consent-headers.test.ts` — removing it is
 * silent once the parameter is made optional to satisfy the compiler.
 */
export async function readPdpaConsentHeaders(
  getConsentId: ConsentIdReader = getOrCreateConsentId,
): Promise<Record<string, string>> {
  const consentId = await readValidatedConsentId(getConsentId);
  return consentId ? { [PDPA_CONSENT_ID_HEADER]: consentId } : {};
}
