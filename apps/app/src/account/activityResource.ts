import type { NotificationActivityListResponse } from "@gogocash/contracts";
import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import { ApiError } from "@mobile/api/client";
import {
  resolveMobileSessionAccountScope,
  type MobileSessionIdentity,
} from "@mobile/auth/session";

/**
 * Rows per page. Matches the API's default so the first request and the app
 * agree on what "page 1" contains — a mismatch would make `totalPages` describe
 * a different pagination than the one the buttons are stepping through.
 */
export const ACTIVITY_PAGE_SIZE = 20;

/** UNtranslated; `ListPagination` runs it through `tc()` so a caller cannot forget. */
export const ACTIVITY_PAGE_SUMMARY_TEMPLATE =
  "Page {page} of {pageCount} · {total} updates";

/**
 * What the screen shows when there is no backend to ask (fixtures mode).
 *
 * Every other account screen supplies one through `useCustomerAccountResource`;
 * this one carries its own because it reads the session directly. Without it the
 * screen renders its empty state forever in the preview the team reviews in, and
 * the row design could never be looked at before it shipped.
 *
 * Deliberately spans all three categories and both destinations a row can open,
 * and the copy is the real catalog's English output — a fixture that flatters
 * the layout with short strings is a fixture that hides the wrap.
 */
export const ACTIVITY_FIXTURE_PAGE: NotificationActivityListResponse = {
  page: 1,
  limit: ACTIVITY_PAGE_SIZE,
  total: 4,
  totalPages: 1,
  data: [
    {
      id: "fixture-1",
      eventKey: "cashback.confirmed",
      category: "money",
      title: "120.00 THB cashback is confirmed",
      body: "Good news — 120.00 THB cashback from Glow Theory is confirmed. It is now part of your withdrawable balance.",
      locale: "en",
      occurredAt: "2026-09-09T09:15:00.000Z",
      path: "/wallet",
    },
    {
      id: "fixture-2",
      eventKey: "withdrawal.paid",
      category: "money",
      title: "500.00 THB has been paid out",
      body: "Your withdrawal of 500.00 THB has been paid to the method on your account.",
      locale: "en",
      occurredAt: "2026-09-07T02:40:00.000Z",
      path: "/wallet",
    },
    {
      id: "fixture-3",
      eventKey: "referral.friend_joined",
      category: "rewards",
      title: "A friend joined with your invite",
      body: "Someone you invited has created their GoGoCash account. You earn a bonus once they shop.",
      locale: "en",
      occurredAt: "2026-09-04T18:02:00.000Z",
      path: "/referral",
    },
    {
      id: "fixture-4",
      eventKey: "security.new_sign_in",
      category: "security",
      title: "New sign-in to your GoGoCash account",
      body: "Your account was signed in to. Details: Signed in with google. If this was not you, secure your account now.",
      locale: "en",
      occurredAt: "2026-09-01T11:30:00.000Z",
      path: "/language",
    },
  ],
};

export type ActivityListRequest = {
  apiUrl: string;
  limit?: number;
  /**
   * The language this screen is rendering in. Sent so the API renders the rows
   * to match, rather than to the stored `User.locale` — `localeSync` pushes that
   * value best-effort and silently, so it can lag the picker by a whole session.
   */
  locale?: string;
  page?: number;
  requestIdentity: MobileSessionIdentity;
};

/**
 * Cache key for one member's Activity page.
 *
 * The account scope keeps one member's money events out of another's cache —
 * the failure mode that matters most here, because two accounts on one device
 * would otherwise show each other's withdrawals. The PAGE is in the key for the
 * ordinary React Query reason: a key that ignored it would serve page 1 from
 * cache when the member pressed Next, and the button would appear dead.
 */
export function resolveActivityQueryKey(
  apiUrl: string,
  requestIdentity: MobileSessionIdentity,
  options: { locale?: string; page?: number } = {},
) {
  return [
    "notification-activity",
    apiUrl,
    resolveMobileSessionAccountScope(requestIdentity) ?? "anon",
    // Normalised so "no page" and "page 1" are one cache entry rather than two
    // requests for the same rows. The LOCALE is in the key because it changes
    // the response body: without it, switching language would re-serve the
    // cached rows in the previous language and the picker would look broken.
    { locale: options.locale ?? "", page: options.page ?? 1 },
  ] as const;
}

export async function listNotificationActivity(
  request: ActivityListRequest,
): Promise<NotificationActivityListResponse> {
  const client = await getSharedMobileApiClient(request.apiUrl);
  if (!client) {
    throw new Error("No mobile session store is available.");
  }

  const page = request.page ?? 1;
  const limit = request.limit ?? ACTIVITY_PAGE_SIZE;
  // Encoded, and omitted entirely when absent: the API whitelists it against
  // the shipped locales, so a junk value is a 400 rather than a silent English
  // page — but only if we do not send one it never asked for.
  const locale = request.locale
    ? `&locale=${encodeURIComponent(request.locale)}`
    : "";

  return client.get<NotificationActivityListResponse>(
    `/notifications/activity?page=${page}&limit=${limit}${locale}`,
    // Pins the response to the session that asked for it: a token refresh or an
    // account switch mid-flight resolves to an error, not to another member's
    // money events rendered under this member's name.
    { expectedSessionIdentity: request.requestIdentity },
  );
}

export function formatActivityApiError(error: unknown): string {
  if (error instanceof ApiError) {
    return error.status > 0
      ? `HTTP ${error.status}: ${error.message}`
      : error.message;
  }
  if (error instanceof Error && error.message.trim()) {
    return error.message;
  }
  return "Could not load your activity.";
}
