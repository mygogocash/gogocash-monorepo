import { afterEach, describe, expect, it, vi } from "vitest";

import {
  formatPaidOnlyCutoverDate,
  PAID_ONLY_WITHDRAW_NOTICE,
  paidOnlyNoticeFrom,
} from "@mobile/account/paidOnlyWithdrawNotice";
import { normalizeCheckWithdrawResponse } from "@mobile/api/walletTypes";
import { translateCopy } from "@mobile/i18n/messages";

/**
 * #3107 (founder decision, 29 Oct 2026, option A): the wallet and withdraw
 * screens announce the paid-only cut-over the server sends. Run this file with
 * TZ=UTC: on a Bangkok-time machine a formatter that forgot the Bangkok zone
 * still names the right day.
 */

/** 13 Nov 2026 00:00 in Bangkok: 17:00 UTC the day before. */
const BANGKOK_MIDNIGHT = "2026-11-12T17:00:00.000Z";
/** The last millisecond of 13 Nov 2026 in Bangkok. */
const BANGKOK_DAY_END = "2026-11-13T16:59:59.999Z";
const WALLET = { netAmount: 10, netAmountTHB: 10, totalPayoutTHB: 10, totalPayoutUSD: 0 };

afterEach(() => {
  vi.restoreAllMocks();
});

describe("#3107 paid-only notice > the cut-over on POST /withdraw/check", () => {
  it("normalizeCheckWithdrawResponse > given the server's ISO cut-over > then it keeps paidOnlyWithdrawFrom", () => {
    expect(
      normalizeCheckWithdrawResponse({ ...WALLET, paidOnlyWithdrawFrom: BANGKOK_MIDNIGHT })?.paidOnlyWithdrawFrom,
    ).toBe(BANGKOK_MIDNIGHT);
  });

  it("normalizeCheckWithdrawResponse > given an older server that omits it > then the payload has no paidOnlyWithdrawFrom key", () => {
    expect(normalizeCheckWithdrawResponse(WALLET)).not.toHaveProperty("paidOnlyWithdrawFrom");
  });

  it.each([
    ["a bare date", "2026-11-13"],
    ["a loose date", "13 Nov 2026"],
    ["an impossible month", "2026-13-45T00:00:00.000Z"],
    ["an offset instead of Z", "2026-11-13T00:00:00+07:00"],
    ["blank", ""],
    ["a number", 1_794_502_800_000],
    ["null", null],
    ["an array holding the instant", [BANGKOK_MIDNIGHT]],
  ])("normalizeCheckWithdrawResponse > given %s > then it drops the value, so no notice shows", (_label, value) => {
    expect(
      normalizeCheckWithdrawResponse({ ...WALLET, paidOnlyWithdrawFrom: value }),
    ).not.toHaveProperty("paidOnlyWithdrawFrom");
  });

  it("paidOnlyNoticeFrom > given a wallet answer with the cut-over > then it returns the instant", () => {
    expect(paidOnlyNoticeFrom({ ...WALLET, paidOnlyWithdrawFrom: BANGKOK_MIDNIGHT })).toBe(BANGKOK_MIDNIGHT);
  });

  it("paidOnlyNoticeFrom > given no cut-over, a fixture or no answer > then null", () => {
    expect(paidOnlyNoticeFrom(WALLET)).toBeNull();
    expect(paidOnlyNoticeFrom({ netAmountTHB: 5, paidOnlyWithdrawFrom: BANGKOK_MIDNIGHT })).toBeNull();
    expect(paidOnlyNoticeFrom(undefined)).toBeNull();
  });
});

describe("#3107 paid-only notice > the cut-over day on the Bangkok calendar", () => {
  it("formatPaidOnlyCutoverDate > given Bangkok midnight (17:00 UTC the day before) > then English names the Bangkok day", () => {
    expect(formatPaidOnlyCutoverDate(BANGKOK_MIDNIGHT, "en")).toBe("13 November 2026");
  });

  it("formatPaidOnlyCutoverDate > given the last millisecond of the Bangkok day > then it is still that day", () => {
    expect(formatPaidOnlyCutoverDate(BANGKOK_DAY_END, "en")).toBe("13 November 2026");
  });

  it("formatPaidOnlyCutoverDate > given Thai > then the Thai month and Buddhist year on the Bangkok day", () => {
    const thai = formatPaidOnlyCutoverDate(BANGKOK_MIDNIGHT, "th") ?? "";
    expect(thai).toMatch(/(^|\s)13\s/);
    expect(thai).not.toMatch(/(^|\s)12\s/);
    expect(thai).toContain("พฤศจิกายน");
    expect(thai).toContain("2569");
  });

  it("formatPaidOnlyCutoverDate > given Vietnamese > then the Bangkok day in Vietnamese", () => {
    const vietnamese = formatPaidOnlyCutoverDate(BANGKOK_MIDNIGHT, "vi") ?? "";
    expect(vietnamese).toMatch(/(^|\s)13\s/);
    expect(vietnamese).not.toMatch(/(^|\s)12\s/);
    expect(vietnamese).toContain("11");
    expect(vietnamese).toContain("2026");
  });

  it("formatPaidOnlyCutoverDate > given an unreadable instant > then null, so no notice shows rather than a wrong date", () => {
    expect(formatPaidOnlyCutoverDate("not a date", "en")).toBeNull();
  });

  it("formatPaidOnlyCutoverDate > given an engine that cannot format the locale or zone > then the Bangkok day as YYYY-MM-DD", () => {
    vi.spyOn(Date.prototype, "toLocaleDateString").mockImplementation(() => {
      throw new RangeError("unsupported");
    });
    expect(formatPaidOnlyCutoverDate(BANGKOK_MIDNIGHT, "en")).toBe("2026-11-13");
  });
});

describe("#3107 paid-only notice > copy", () => {
  it("PAID_ONLY_WITHDRAW_NOTICE > is the founder-approved English, word for word", () => {
    expect(PAID_ONLY_WITHDRAW_NOTICE).toBe(
      "From {date}, cashback becomes withdrawable once the shop has paid GoGoCash. Until then it shows as Pending. Cashback approved before {date} is not affected.",
    );
  });

  it("translateCopy > given English and a date > then the date fills both places", () => {
    expect(translateCopy(PAID_ONLY_WITHDRAW_NOTICE, "en", { date: "13 November 2026" })).toBe(
      "From 13 November 2026, cashback becomes withdrawable once the shop has paid GoGoCash. Until then it shows as Pending. Cashback approved before 13 November 2026 is not affected.",
    );
  });

  it.each(["th", "vi"] as const)(
    "translateCopy > given %s > then the overlay has its own sentence, the date in both places and the wallet's own Pending word",
    (locale) => {
      const template = translateCopy(PAID_ONLY_WITHDRAW_NOTICE, locale);
      expect(template).not.toBe(PAID_ONLY_WITHDRAW_NOTICE);
      expect(template.split("{date}").length - 1).toBe(2);
      expect(template).toContain("GoGoCash");
      expect(template).toContain(translateCopy("Pending", locale));
      const filled = translateCopy(PAID_ONLY_WITHDRAW_NOTICE, locale, { date: "D-DAY" });
      expect(filled.split("D-DAY").length - 1).toBe(2);
      expect(filled).not.toContain("{date}");
    },
  );
});
