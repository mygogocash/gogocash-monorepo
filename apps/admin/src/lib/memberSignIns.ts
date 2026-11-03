import {
  BANGKOK_UTC_OFFSET_MS,
  bangkokDayKey,
  type AdminV2MemberSignIn,
  type AdminV2MemberSignInsQuery,
  type AdminV2SignInAction,
  type AdminV2SignInMethod,
} from "@gogocash/contracts";

import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

/**
 * #3478: one member's sign-ins and registrations as the admin shows them,
 * read from `GET /admin/members/:userId/sign-ins` (`getMemberSignIns`, #4693).
 * Shared by the classic Login Tracking tab and the redesigned Login and
 * tracking page; the member hub takes the action and IP words from here too.
 * The two tables print Bangkok time whatever the browser's zone, as the
 * contract says, so a row's day always matches the Bangkok days the filters
 * send. The app does not report its platform or version on sign-in yet, so
 * those read "Not reported" until it does.
 */

/** Under each Login tab's filters. */
export const SIGN_IN_LOG_NOTE =
  "Times are Bangkok time. Firebase is the app's own sign-in: Google, Apple, Facebook, phone or email. Each sign-in is kept for 90 days.";

/** The board's empty state (MemberC, isEmpty), on both tabs. */
export const NO_SIGN_INS = "No login history yet";
export const NO_MATCHING_SIGN_INS = "No sign-ins match these filters.";

const UNKNOWN = "Unknown";
const NOT_REPORTED = "Not reported";

const ACTION_WORDS: Readonly<Record<AdminV2SignInAction, string>> = {
  sign_in: "Sign in",
  register: "Register",
};

const METHOD_WORDS: Readonly<Record<AdminV2SignInMethod, string>> = {
  firebase: "Firebase",
  line: "LINE",
  minipay: "MiniPay",
  telegram: "Telegram",
  telegram_miniapp: "Telegram mini app",
};

/**
 * `TAP_CLIENT_PLATFORMS` on the API (`tracking-tap/tap-client.ts`). The app
 * sends `miniapp` only inside MiniPay (`apps/app/src/api/clientBuildHeader.ts`).
 */
const PLATFORM_WORDS: Readonly<Record<string, string>> = {
  ios: "iOS",
  android: "Android",
  web: "Web",
  miniapp: "MiniPay",
};

export type SignInLine = {
  id: string;
  /** dd/mm/yyyy in Bangkok, or "Unknown" for a time that cannot be read. */
  date: string;
  /** hh:mm in Bangkok; empty when the time cannot be read. */
  time: string;
  /** "Sign in · LINE". */
  action: string;
  ip: string;
  /** The edge secret did not prove this IP (`ipTrusted` false). */
  unverified: boolean;
  /** "iOS · 3.12.0", or "Not reported". */
  app: string;
};

/** dd/mm/yyyy and hh:mm in Bangkok (UTC+7, no daylight saving). */
function bangkokTime(at: string): { date: string; time: string } {
  const ms = Date.parse(at);
  const date = Number.isNaN(ms)
    ? null
    : bangkokDayKey(ms, { format: "DD/MM/YYYY" });
  if (date === null) return { date: UNKNOWN, time: "" };
  const time = new Date(ms + BANGKOK_UTC_OFFSET_MS).toISOString().slice(11, 16);
  return { date, time };
}

/**
 * The IP as both views show it: "Unknown" when the API could not read one,
 * and then never marked unverified. A missing value counts as unread.
 */
export function signInIp(row: Pick<AdminV2MemberSignIn, "ip" | "ipTrusted">): {
  text: string;
  known: boolean;
  unverified: boolean;
} {
  const ip = row.ip?.trim() ?? "";
  return {
    text: ip || UNKNOWN,
    known: ip !== "",
    unverified: ip !== "" && row.ipTrusted !== true,
  };
}

/** "Sign in · LINE". A value the contract does not list shows as sent. */
export function signInAction(
  row: Pick<AdminV2MemberSignIn, "action" | "authMethod">,
): string {
  const action = ACTION_WORDS[row.action] ?? row.action;
  const method = METHOD_WORDS[row.authMethod] ?? row.authMethod;
  return `${action} · ${method}`;
}

function appWords(
  row: Pick<AdminV2MemberSignIn, "platform" | "appVersion">,
): string {
  const platform = row.platform?.trim() ?? "";
  const version = row.appVersion?.trim() ?? "";
  const parts = [
    PLATFORM_WORDS[platform.toLowerCase()] ?? platform,
    version,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : NOT_REPORTED;
}

/** One table line per row, in the order the API sent them (newest first). */
export function signInLines(
  rows: readonly AdminV2MemberSignIn[],
): SignInLine[] {
  return rows.map((row, index) => {
    const { date, time } = bangkokTime(row.at);
    const ip = signInIp(row);
    return {
      id: `${row.at}-${index}`,
      date,
      time,
      action: signInAction(row),
      ip: ip.text,
      unverified: ip.unverified,
      app: appWords(row),
    };
  });
}

/**
 * The read's query as the API takes it. A blank filter is left out: the API
 * refuses an empty `from`, `to` or `ip`.
 */
export function signInsQuery(filter: {
  from?: string | null;
  to?: string | null;
  ip?: string;
  page: number;
  limit: number;
}): AdminV2MemberSignInsQuery {
  const ip = filter.ip?.trim() ?? "";
  return {
    ...(filter.from ? { from: filter.from } : {}),
    ...(filter.to ? { to: filter.to } : {}),
    ...(ip ? { ip } : {}),
    page: filter.page,
    limit: filter.limit,
  };
}

/**
 * A read the API refused, in its own words: 400 (a filter it does not take),
 * 403 (a role or market outside the admin's) or 404 (no such member). Try
 * again cannot change those. Null for a failure that can pass (5xx, a
 * timeout, no connection). The admin client rejects with the response
 * itself, so `status` sits on the error.
 */
export function signInsRefusal(error: unknown): string | null {
  const status = (error as { status?: unknown } | null)?.status;
  if (status !== 400 && status !== 403 && status !== 404) return null;
  return getApiErrorMessage(error, "The sign-ins could not be read.");
}
