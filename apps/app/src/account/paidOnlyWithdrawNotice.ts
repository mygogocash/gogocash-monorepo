import { normalizeCheckWithdrawResponse } from "@mobile/api/walletTypes";
import { dateLocaleFor } from "@mobile/i18n/dateLocale";
import { WALLET_REPORTING_TIMEZONE } from "@mobile/wallet/transactionDateFilter";

/**
 * #3107 (founder decision, 29 Oct 2026, option A): the notice the wallet and
 * withdraw screens show before and after the paid-only cut-over. Word for word
 * as approved, so `tc()` finds the Thai and Vietnamese overlay entries; the
 * `{date}` tokens are filled after the lookup.
 */
export const PAID_ONLY_WITHDRAW_NOTICE =
  "From {date}, cashback becomes withdrawable once the shop has paid GoGoCash. Until then it shows as Pending. Cashback approved before {date} is not affected.";

/** Asia/Bangkok is UTC+7 all year (no daylight saving). */
const BANGKOK_OFFSET_MS = 7 * 60 * 60 * 1000;

/**
 * The cut-over the server announces on `POST /withdraw/check`, or null for no
 * notice: an older server, the switch unset, the notice window over, fixtures
 * mode, or a payload that is not a wallet answer.
 */
export function paidOnlyNoticeFrom(wallet: unknown): string | null {
  return normalizeCheckWithdrawResponse(wallet)?.paidOnlyWithdrawFrom ?? null;
}

/**
 * The cut-over day in the reader's language, on the Bangkok calendar: "13
 * November 2026", "13 พฤศจิกายน 2569", "13 tháng 11, 2026". The cut-over is
 * usually Bangkok midnight, 17:00 UTC the day before, so formatting in the
 * phone's own zone would name the wrong day. Null when the instant is
 * unreadable: no notice rather than a wrong date.
 */
export function formatPaidOnlyCutoverDate(iso: string, locale: string): string | null {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  try {
    return new Date(ms).toLocaleDateString(dateLocaleFor(locale), {
      day: "numeric",
      month: "long",
      timeZone: WALLET_REPORTING_TIMEZONE,
      year: "numeric",
    });
  } catch {
    // An engine without this locale or zone still names the Bangkok day.
    return new Date(ms + BANGKOK_OFFSET_MS).toISOString().slice(0, 10);
  }
}
