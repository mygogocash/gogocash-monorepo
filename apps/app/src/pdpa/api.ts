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

/**
 * #5722 (founder decision, 7 Nov 2026): the English a failed data export request
 * shows, for both settings pages to pass through tc(). An export whose email may
 * have been delivered answers PDPA_EXPORT_EMAIL_UNCONFIRMED, on its own 503 and on
 * the 429 of a request within 24 hours, and the member is sent to the inbox
 * instead of a retry that cannot work for a day. Every other failure keeps the
 * generic submit line (or the connection line when the request never left).
 * Reads the shape, like `userErrorMessageFromUnknown`: the code is allowlisted
 * by the API's error filter and pattern-checked by ApiError.
 */
export function pdpaExportErrorMessage(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "PDPA_EXPORT_EMAIL_UNCONFIRMED") {
    return pdpaExportErrorMessages.emailUnconfirmed;
  }
  return userErrorMessageFromUnknown(error, toastErrorMessages.submitRequestFailed);
}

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
export async function recordCookieConsent(
  baseUrl: string,
  payload: RecordCookieConsentInput,
): Promise<boolean> {
  if (!baseUrl) {
    return false;
  }
  try {
    const response = await fetch(
      `${baseUrl.replace(/\/+$/, "")}/pdpa/consent`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      },
    );
    reportMaintenancePauseFromResponse(response);
    return response.ok;
  } catch {
    return false;
  }
}
import { reportMaintenancePauseFromResponse } from "@mobile/maintenance/maintenanceWrites";
import type { MobileApiRequestOptions } from "@mobile/api/client";
import type { MobileSessionIdentity } from "@mobile/auth/session";
import {
  pdpaExportErrorMessages,
  toastErrorMessages,
  userErrorMessageFromUnknown,
} from "@mobile/i18n/toastMessages";
