import { createElement } from "react";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ locale: "en" as "en" | "th" }));

// Same seam the sibling wallet render suites mock: the screen module pulls in
// AccountPageShell -> ... -> expo-localization, which needs the native `expo`
// global that does not exist under happy-dom.
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

// The harness stubs useCopy to English; read the shipped catalogs instead so
// the Thai line is measured, not assumed.
vi.mock("@mobile/i18n/useCopy", async () => {
  const { translateCopy } = await vi.importActual<typeof import("@mobile/i18n/messages")>(
    "@mobile/i18n/messages",
  );
  const tc = (english: string, values?: Readonly<Record<string, string | number>>) =>
    translateCopy(english, state.locale, values);
  return {
    useCopy: () => tc,
    useCopyLine: () => (line: { text: string; values?: Readonly<Record<string, string | number>> }) =>
      tc(line.text, line.values),
    useActiveLocale: () => state.locale,
  };
});

import { mapListCheckToWalletTxRows } from "@mobile/api/walletTransactions";
import { ToastProvider } from "@mobile/components/Toast";
import { WalletTransactions } from "@mobile/screens/CustomerWalletScreen";

// #3052 — the legacy wallet list (desktop, and every member not on v2) must
// say why a failed order was not paid, in the member's language, and never
// print the partner's note where the product goes. The row has no product
// title, so its info line is empty and only the reason can fill it.
const rejected = (o: Record<string, unknown> = {}) =>
  mapListCheckToWalletTxRows({
    allConversions: [
      {
        conversion_id: 763322654,
        offer_name_display: "Shopee",
        payoutNew: 170.13,
        currency: "THB",
        conversion_status: "rejected",
        affiliate_remarks: "Not match with advertiser report",
        datetime_conversion: "2026-06-06T00:00:00.000Z",
        ...o,
      },
    ],
    withdrawList: [],
  });

function renderList(locale: "en" | "th", rows = rejected()) {
  state.locale = locale;
  return render(
    createElement(ToastProvider, null, createElement(WalletTransactions, { rows })),
  );
}

beforeEach(() => {
  // scrollIntoView is not implemented by happy-dom; filter resets call it on web.
  Element.prototype.scrollIntoView = vi.fn();
});

describe("legacy wallet list > failed order reason (#3052)", () => {
  it("shows a Thai member the reason in Thai and never the partner's note", () => {
    renderList("th");
    expect(
      screen.getByText(
        "ร้านค้าไม่พบคำสั่งซื้อนี้ในรายงานยอดขาย (เช่น ยกเลิก/คืนสินค้า หรือมีการคลิกลิงก์อื่นก่อนชำระเงิน)",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/advertiser report/i)).toBeNull();
  });

  it("shows the plain English reason in English", () => {
    renderList("en");
    expect(
      screen.getByText(
        "The store did not confirm this order in its sales report (e.g. cancelled/returned, or another link was clicked before payment)",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/advertiser report/i)).toBeNull();
  });

  it("keeps the product on its own line above the reason", () => {
    renderList("en", rejected({ adv_sub3: "Thick 4-ply tissue paper" }));
    expect(screen.getByText("Thick 4-ply tissue paper")).toBeTruthy();
    expect(
      screen.getByText(
        "The store did not confirm this order in its sales report (e.g. cancelled/returned, or another link was clicked before payment)",
      ),
    ).toBeTruthy();
  });
});
