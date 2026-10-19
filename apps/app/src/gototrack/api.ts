import type { MobileApiRequestOptions } from "@mobile/api/client";
import type { MobileSessionIdentity } from "@mobile/auth/session";

export type DetectionMethod =
  | "android_package"
  | "browser_url"
  | "notification"
  | "screenshot_ocr"
  | "manual";

export type GoGoTrackPlatform = "android" | "ios" | "web" | "line";

export type GoGoTrackDetectionRequest = {
  method: DetectionMethod;
  packageName?: string;
  url?: string;
  notificationText?: string;
  merchantHint?: string;
  screenshotJobId?: string;
  observedAt: string;
  platform: GoGoTrackPlatform;
  appVersion?: string;
};

export type GoGoTrackDetectionResponse = {
  detectionEventId?: string;
  matched: boolean;
  merchantId?: string;
  merchantName?: string;
  brandSlug?: string;
  offerId?: number;
  networkMerchantId?: number;
  cashbackRate?: string;
  confidenceScore?: number;
  recommendedAction?: "activate" | "ignore" | "manual_review";
};

export type GoGoTrackActivationRequest = {
  detectionEventId?: string;
  merchantId: string;
  offerId: number;
  networkMerchantId: number;
  source:
    | "gototrack"
    | "gototrack_background_prompt"
    | "gototrack_agent"
    | "golink"
    | "shop_detail"
    | "line";
};

export type GoGoTrackActivationResponse = {
  activationEventId: string;
  deeplink: string;
  expiresAt?: string;
};

export type GoGoTrackSettingsUpdate = {
  enabled?: boolean;
  usageStatsEnabled?: boolean;
  notificationListenerEnabled?: boolean;
  screenshotRecoveryEnabled?: boolean;
  backgroundPromptsEnabled?: boolean;
};

export type GoGoTrackBaseClient = {
  get<TResponse = unknown>(
    path: string,
    requestOptions?: MobileApiRequestOptions,
  ): Promise<TResponse>;
  post<TResponse = unknown>(
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
    requestOptions?: MobileApiRequestOptions,
  ): Promise<TResponse>;
};

const sanitizeDetectionUrl = (url?: string) => {
  const trimmedUrl = url?.trim();
  if (!trimmedUrl) return undefined;

  const candidate = /^https?:\/\//i.test(trimmedUrl) ? trimmedUrl : `https://${trimmedUrl}`;

  try {
    const parsedUrl = new URL(candidate);
    if (!["http:", "https:"].includes(parsedUrl.protocol) || !parsedUrl.hostname) {
      return undefined;
    }

    return parsedUrl.origin.toLowerCase();
  } catch {
    return undefined;
  }
};

const sanitizeDetectionText = (text?: string) => {
  if (!text) return undefined;

  const sanitized = text
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, "[redacted-email]")
    .replace(/\b\d{8,}\b/g, "[redacted-number]")
    .replace(/\+?\b(?:\d[\d\s().-]{7,}\d)\b/g, "[redacted-phone]")
    .replace(/https?:\/\/\S+/gi, "[redacted-url]")
    .replace(/\s+/g, " ")
    .trim();

  return sanitized ? sanitized.slice(0, 240) : undefined;
};

const sanitizeDetectionRequest = (
  request: GoGoTrackDetectionRequest,
): GoGoTrackDetectionRequest => ({
  ...request,
  url: sanitizeDetectionUrl(request.url),
  notificationText: sanitizeDetectionText(request.notificationText),
});

export function createGoGoTrackApi(
  client: GoGoTrackBaseClient,
  expectedSessionIdentity?: MobileSessionIdentity,
) {
  const requestOptions = expectedSessionIdentity
    ? { expectedSessionIdentity }
    : undefined;

  // Preserve the original call arity for fixture/test overrides. Production
  // callers pass an initiating identity so the shared client rejects both a
  // pre-fetch A -> B switch and a response that arrives after that switch.
  function get<TResponse>(path: string): Promise<TResponse> {
    return requestOptions
      ? client.get<TResponse>(path, requestOptions)
      : client.get<TResponse>(path);
  }

  function post<TResponse>(
    path: string,
    body?: unknown,
  ): Promise<TResponse> {
    return requestOptions
      ? client.post<TResponse>(path, body, undefined, requestOptions)
      : client.post<TResponse>(path, body);
  }

  return {
    /** Every live brand in the member's market (mapped merchants first). */
    getMerchants(country?: string) {
      const params = country ? `?country=${encodeURIComponent(country)}` : "";
      return get(`/gototrack/merchants${params}`);
    },
    searchMerchants(query?: string) {
      const params =
        query && query.trim().length > 0
          ? `?q=${encodeURIComponent(query.trim())}`
          : "";
      return get(`/gototrack/merchants/search${params}`);
    },
    detect(request: GoGoTrackDetectionRequest) {
      return post<GoGoTrackDetectionResponse>(
        "/gototrack/detect",
        sanitizeDetectionRequest(request),
      );
    },
    activate(request: GoGoTrackActivationRequest) {
      return post<GoGoTrackActivationResponse>(
        "/gototrack/activate",
        request,
      );
    },
    getTimeline() {
      return get("/gototrack/timeline");
    },
    createScreenshotJob() {
      return post("/gototrack/screenshot");
    },
    getScreenshotJob(id: string) {
      return get(`/gototrack/screenshot/${id}`);
    },
    getSettings() {
      return get("/gototrack/settings");
    },
    updateSettings(settings: GoGoTrackSettingsUpdate) {
      return post("/gototrack/settings", settings);
    },
  };
}
