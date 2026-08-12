import { getSharedSessionStore } from "@mobile/auth/sharedSessionStore";
import {
  mobileSessionMatchesIdentity,
  resolveMobileSessionAccountScope,
  resolveMobileSessionIdentity,
  type MobileSession,
  type MobileSessionStore,
} from "@mobile/auth/session";
import { getOrCreateConsentId } from "@mobile/pdpa/cookieConsentStorage";
import {
  PDPA_CONSENT_ID_HEADER,
  readPdpaConsentHeaders,
  type ConsentIdReader,
} from "@mobile/pdpa/consentHeaders";

type Attempt = { generation: number; accessToken: string };
const latestAttemptByAccount = new Map<string, Attempt>();
let attemptGeneration = 0;

type ConsentAccountLinkRepairOptions = {
  apiUrl: string;
  fetchImpl?: typeof fetch;
  getConsentId?: ConsentIdReader;
  getSessionStore?: () => Promise<MobileSessionStore | null>;
  session: MobileSession | null;
};

/**
 * Repair one authenticated account/install link at most once per session token.
 * A token change (normal refresh) permits one new attempt; failures never poll,
 * retry, refresh, clear, or otherwise mutate the authoritative auth session.
 */
export async function repairConsentAccountLinkOnce({
  apiUrl,
  fetchImpl = fetch,
  getConsentId = getOrCreateConsentId,
  getSessionStore = getSharedSessionStore,
  session,
}: ConsentAccountLinkRepairOptions): Promise<boolean> {
  const initialIdentity = resolveMobileSessionIdentity(session);
  const baseUrl = normalizeApiBaseUrl(apiUrl);
  if (!initialIdentity || !baseUrl) {
    return false;
  }

  // Opaque legacy sessions share a private fallback bucket. A token change still
  // supersedes the prior attempt; raw credentials never leave this module.
  const accountKey = resolveMobileSessionAccountScope(session) ?? "opaque-session";
  const previous = latestAttemptByAccount.get(accountKey);
  if (previous?.accessToken === initialIdentity.accessToken) {
    return false;
  }

  const attempt = {
    accessToken: initialIdentity.accessToken,
    generation: ++attemptGeneration,
  };
  latestAttemptByAccount.set(accountKey, attempt);

  try {
    const consentHeaders = await readPdpaConsentHeaders(getConsentId);
    if (!consentHeaders[PDPA_CONSENT_ID_HEADER]) {
      return false;
    }
    if (latestAttemptByAccount.get(accountKey) !== attempt) {
      return false;
    }

    const sessionStore = await getSessionStore();
    const currentSession = await sessionStore?.getSession();
    const currentIdentity = resolveMobileSessionIdentity(currentSession);
    if (
      !sessionStore ||
      !currentIdentity ||
      !mobileSessionMatchesIdentity(currentSession, initialIdentity) ||
      latestAttemptByAccount.get(accountKey) !== attempt
    ) {
      return false;
    }

    // A refresh may finish while consent storage is hydrating. Use the fresh
    // token only after proving it still belongs to the same account, and mark it
    // attempted so the session-change effect cannot duplicate this request.
    attempt.accessToken = currentIdentity.accessToken;
    const response = await fetchImpl(`${baseUrl}/pdpa/consent/account-link`, {
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${currentIdentity.accessToken}`,
        ...consentHeaders,
      },
      method: "POST",
    });
    if (!response.ok) {
      return false;
    }

    const finalSession = await sessionStore.getSession();
    return mobileSessionMatchesIdentity(finalSession, currentIdentity);
  } catch {
    return false;
  }
}

function normalizeApiBaseUrl(raw: string): string | null {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" || parsed.protocol === "http:"
      ? trimmed
      : null;
  } catch {
    return null;
  }
}

export function resetConsentAccountLinkRepairForTests(): void {
  latestAttemptByAccount.clear();
  attemptGeneration = 0;
}
