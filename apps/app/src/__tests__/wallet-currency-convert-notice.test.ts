import { describe, expect, it } from "vitest";

import {
  resolveWalletBaseCurrency,
  shouldShowWalletCurrencyConvertNotice,
  walletCurrencyConvertNoticeCopy,
  WALLET_CURRENCY_CONVERT_NOTICE_THB,
  WALLET_CURRENCY_CONVERT_NOTICE_USD,
  WALLET_CURRENCY_FAQ_ANSWER,
  WALLET_CURRENCY_FAQ_QUESTION,
} from "@mobile/account/walletCurrencyConvertNotice";
import { webMissingOrdersPage } from "@mobile/design/webDesignParity";
import { EN_VALUE_TO_KEY, MESSAGES, translateCopy } from "@mobile/i18n/messages";

/**
 * #2625 — mixed THB/USD pending rows need an explanation that payout currency
 * follows country base and foreign amounts convert on approval.
 */
describe("resolveWalletBaseCurrency", () => {
  it("given Thailand > then pays in THB", () => {
    expect(resolveWalletBaseCurrency("TH")).toBe("THB");
    expect(resolveWalletBaseCurrency("th")).toBe("THB");
  });

  it("given any other country > then pays in USD", () => {
    expect(resolveWalletBaseCurrency("VN")).toBe("USD");
    expect(resolveWalletBaseCurrency("US")).toBe("USD");
  });
});

describe("walletCurrencyConvertNoticeCopy", () => {
  it("names the country base currency in the notice", () => {
    expect(walletCurrencyConvertNoticeCopy("THB")).toBe(
      WALLET_CURRENCY_CONVERT_NOTICE_THB,
    );
    expect(walletCurrencyConvertNoticeCopy("USD")).toBe(
      WALLET_CURRENCY_CONVERT_NOTICE_USD,
    );
  });
});

describe("shouldShowWalletCurrencyConvertNotice", () => {
  const thbPending = {
    currency: "THB",
    kind: "earn",
    status: "pending",
  } as const;
  const usdPending = {
    currency: "USD",
    kind: "earn",
    status: "pending",
  } as const;

  it("given a Thailand member with pending USD cashback > then shows the notice", () => {
    expect(
      shouldShowWalletCurrencyConvertNotice({
        baseCurrency: "THB",
        rows: [thbPending, usdPending],
        summaryBlocking: false,
      }),
    ).toBe(true);
  });

  it("given every pending earn matches the base currency > then stays silent", () => {
    expect(
      shouldShowWalletCurrencyConvertNotice({
        baseCurrency: "THB",
        rows: [thbPending, { ...thbPending, currency: "thb" }],
        summaryBlocking: false,
      }),
    ).toBe(false);
  });

  it("given foreign currency only on approved or withdraw rows > then stays silent", () => {
    expect(
      shouldShowWalletCurrencyConvertNotice({
        baseCurrency: "THB",
        rows: [
          { currency: "USD", kind: "earn", status: "success" },
          { currency: "USD", kind: "withdraw", status: "pending" },
        ],
        summaryBlocking: false,
      }),
    ).toBe(false);
  });

  it("given the feed is still loading > then stays silent rather than flashing", () => {
    expect(
      shouldShowWalletCurrencyConvertNotice({
        baseCurrency: "THB",
        rows: [usdPending],
        summaryBlocking: true,
      }),
    ).toBe(false);
  });
});

describe("wallet currency convert copy — i18n", () => {
  const english = [
    WALLET_CURRENCY_FAQ_QUESTION,
    WALLET_CURRENCY_FAQ_ANSWER,
    WALLET_CURRENCY_CONVERT_NOTICE_THB,
    WALLET_CURRENCY_CONVERT_NOTICE_USD,
  ] as const;

  it.each(english)("reaches Thai and Vietnamese: %s", (value) => {
    const key = EN_VALUE_TO_KEY.get(value);
    expect(key, `"${value}" missing from catalog`).toBeDefined();
    expect(MESSAGES.th[key!]).toBeTruthy();
    expect(MESSAGES.vi[key!]).toBeTruthy();
    expect(translateCopy(value, "th")).not.toBe(value);
    expect(translateCopy(value, "vi")).not.toBe(value);
  });

  it("cashback FAQ set carries the same Q/A the FAQs page renders", () => {
    expect(webMissingOrdersPage.faqs).toContainEqual({
      answer: WALLET_CURRENCY_FAQ_ANSWER,
      question: WALLET_CURRENCY_FAQ_QUESTION,
    });
  });
});
