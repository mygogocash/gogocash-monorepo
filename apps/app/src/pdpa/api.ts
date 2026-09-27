export type PdpaDataExportRequest = {
  // Locale only — the subject is the authenticated caller. There is deliberately
  // no caller-supplied subject-identifier field on this request: a caller must
  // never be able to request another person's data export by passing an id. The
  // backend resolves the subject from the bearer token on the session-bound
  // endpoint below.
  locale?: "en" | "th";
};

/** Sync-send contract from POST /pdpa/data-export. */
export type PdpaDataExportResponse = {
  requestId: string;
  status: "sent" | "failed";
  delivery: "attachment" | "link";
};

export type PdpaBaseClient = {
  get<TResponse = unknown>(path: string): Promise<TResponse>;
  post<TResponse = unknown>(
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
    requestOptions?: MobileApiRequestOptions,
  ): Promise<TResponse>;
};

export function createPdpaApi(
  client: PdpaBaseClient,
  expectedSessionIdentity?: MobileSessionIdentity,
) {
  return {
    requestDataExport(request: PdpaDataExportRequest = {}) {
      return expectedSessionIdentity
        ? client.post<PdpaDataExportResponse>(
            "/pdpa/data-export",
            request,
            undefined,
            { expectedSessionIdentity },
          )
        : client.post<PdpaDataExportResponse>("/pdpa/data-export", request);
    },
  };
}

export type CookieConsentPurpose = {
  purposeCode: string;
  granted: boolean;
  consentText?: string;
};

export type RecordCookieConsentInput = {
  consentId: string;
  method: string;
  purposes: CookieConsentPurpose[];
  locale?: "en" | "th";
  /**
   * #2230 — CONSENT_POLICY_VERSION at decision time, so the server row can say
   * WHICH notice was agreed to rather than only its wording. Optional on the
   * wire for deploy-order safety, but every current caller sends it.
   */
  policyVersion?: number;
};

// prod-readiness F13: cookie/tracking consent is captured for anonymous
// (pre-login) visitors, so it is a plain session-less POST to the real API
// base — NOT the session-bound createPdpaApi client. Returns true ONLY when the
// server actually persisted the consent, so the caller can avoid marking the
// banner dismissed (and silently losing consent) on a failed write. Previously
// the banner POSTed to a non-existent web-relative `/api/pdpa/consent`, swallowed
// the 404, and dismissed anyway.
//
// Bounded: React Native's Android networking has no default timeout (OkHttp is
// built with 0 = infinite) and iOS waits 60 s. An unanswered POST used to leave
// the caller waiting for the whole session — the native consent alert stuck in
// "saving" with the member's choice neither saved nor offered again. After
// RECORD_COOKIE_CONSENT_TIMEOUT_MS the request is aborted and reported as not
// persisted, so the caller shows its failure path (Try again / Not now). The
// race covers a transport that ignores the abort.
export const RECORD_COOKIE_CONSENT_TIMEOUT_MS = 10_000;

export async function recordCookieConsent(
  baseUrl: string,
  payload: RecordCookieConsentInput,
  options: { timeoutMs?: number } = {},
): Promise<boolean> {
  if (!baseUrl) {
    return false;
  }
  const controller =
    typeof AbortController === "function" ? new AbortController() : null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<boolean>((resolve) => {
    timer = setTimeout(
      () => {
        controller?.abort();
        resolve(false);
      },
      Math.max(1, options.timeoutMs ?? RECORD_COOKIE_CONSENT_TIMEOUT_MS),
    );
  });
  try {
    const request = fetch(`${baseUrl.replace(/\/+$/, "")}/pdpa/consent`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      ...(controller ? { signal: controller.signal } : {}),
    }).then(
      (response) => response.ok,
      () => false,
    );
    return await Promise.race([request, timedOut]);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
import type { MobileApiRequestOptions } from "@mobile/api/client";
import type { MobileSessionIdentity } from "@mobile/auth/session";
