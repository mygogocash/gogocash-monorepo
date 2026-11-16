import { reportMaintenancePauseFromResponse } from "@mobile/maintenance/maintenanceWrites";
import { getSharedSessionStore } from "@mobile/auth/sharedSessionStore";
import {
  mobileSessionMatchesIdentity,
  resolveMobileSessionAccountScope,
  resolveMobileSessionIdentity,
  type MobileSession,
  type MobileSessionStore,
} from "@mobile/auth/session";
import { sha256Hex } from "@mobile/legal/runtimeLegalDocuments";
import { getOrCreateConsentId } from "@mobile/pdpa/cookieConsentStorage";
import {
  PDPA_CONSENT_ID_HEADER,
  readPdpaConsentHeaders,
  type ConsentIdReader,
} from "@mobile/pdpa/consentHeaders";

type Attempt = {
  abort: (() => void) | undefined;
  cancelled: boolean;
  generation: number;
  tokenFingerprint: string;
};
const latestAttemptByAccount = new Map<string, Attempt>();
let attemptGeneration = 0;
const ACCOUNT_LINK_REQUEST_TIMEOUT_MS = 5_000;

type ConsentAccountLinkRepairOptions = {
  apiUrl: string;
  fetchImpl?: typeof fetch;
  getConsentId?: ConsentIdReader;
  getSessionStore?: () => Promise<MobileSessionStore | null>;
  /** Whole-operation deadline, including session-store resolution and reads. */
  requestTimeoutMs?: number;
  session: MobileSession | null;
};

function cancelAttempt(attempt: Attempt): void {
  attempt.cancelled = true;
  attempt.abort?.();
  attempt.abort = undefined;
}

function isCurrentAttempt(accountKey: string, attempt: Attempt): boolean {
  return (
    !attempt.cancelled &&
    latestAttemptByAccount.get(accountKey)?.generation === attempt.generation
  );
}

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
  requestTimeoutMs = ACCOUNT_LINK_REQUEST_TIMEOUT_MS,
  session,
}: ConsentAccountLinkRepairOptions): Promise<boolean> {
  const initialIdentity = resolveMobileSessionIdentity(session);
  const baseUrl = normalizeApiBaseUrl(apiUrl);
  if (!initialIdentity || !baseUrl) {
    return false;
  }

  // Opaque legacy sessions share a private fallback bucket. A token change still
  // supersedes the prior attempt. The long-lived map stores only a SHA-256
  // fingerprint; the bearer itself exists only inside this bounded invocation.
  const accountKey =
    resolveMobileSessionAccountScope(session) ?? "opaque-session";
  const tokenFingerprint = sha256Hex(initialIdentity.accessToken);
  const previous = latestAttemptByAccount.get(accountKey);
  if (previous?.tokenFingerprint === tokenFingerprint) {
    return false;
  }
  if (previous) cancelAttempt(previous);

  const controller = new AbortController();
  const attempt: Attempt = {
    abort: () => controller.abort(),
    cancelled: false,
    generation: ++attemptGeneration,
    tokenFingerprint,
  };
  latestAttemptByAccount.set(accountKey, attempt);

  let operationTimeout: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<boolean>((resolve) => {
    operationTimeout = setTimeout(
      () => {
        cancelAttempt(attempt);
        resolve(false);
      },
      Math.max(1, requestTimeoutMs),
    );
  });

  const operation = (async (): Promise<boolean> => {
    const consentHeaders = await readPdpaConsentHeaders(getConsentId);
    if (
      !consentHeaders[PDPA_CONSENT_ID_HEADER] ||
      !isCurrentAttempt(accountKey, attempt)
    ) {
      return false;
    }

    const sessionStore = await getSessionStore();
    if (!sessionStore || !isCurrentAttempt(accountKey, attempt)) {
      return false;
    }

    const currentSession = await sessionStore.getSession();
    if (!isCurrentAttempt(accountKey, attempt)) {
      return false;
    }
    const currentIdentity = resolveMobileSessionIdentity(currentSession);
    if (
      !currentIdentity ||
      !mobileSessionMatchesIdentity(currentSession, initialIdentity)
    ) {
      return false;
    }

    // A refresh may finish while consent storage is hydrating. Use the fresh
    // token only after proving it still belongs to the same account, and mark its
    // non-secret fingerprint attempted so the session-change effect cannot
    // duplicate this request.
    attempt.tokenFingerprint = sha256Hex(currentIdentity.accessToken);
    const response = await fetchImpl(`${baseUrl}/pdpa/consent/account-link`, {
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${currentIdentity.accessToken}`,
        ...consentHeaders,
      },
      method: "POST",
      signal: controller.signal,
    });
    reportMaintenancePauseFromResponse(response);
    if (!isCurrentAttempt(accountKey, attempt) || !response.ok) {
      return false;
    }

    const finalSession = await sessionStore.getSession();
    return (
      isCurrentAttempt(accountKey, attempt) &&
      mobileSessionMatchesIdentity(finalSession, currentIdentity)
    );
  })();

  try {
    return await Promise.race([operation, timeout]);
  } catch {
    return false;
  } finally {
    if (operationTimeout) clearTimeout(operationTimeout);
    attempt.abort = undefined;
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

/** Drop repair lifecycle state when the authoritative backend session ends. */
export function clearConsentAccountLinkRepairState(): void {
  for (const attempt of latestAttemptByAccount.values()) {
    cancelAttempt(attempt);
  }
  latestAttemptByAccount.clear();
}

export function resetConsentAccountLinkRepairForTests(): void {
  clearConsentAccountLinkRepairState();
  attemptGeneration = 0;
}
