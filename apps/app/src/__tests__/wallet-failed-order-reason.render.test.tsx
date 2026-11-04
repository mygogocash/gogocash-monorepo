import { createElement } from "react";
import { IntlProvider } from "react-intl";
import { fireEvent, render, screen, within } from "@testing-library/react";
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
  const { translateCopy } = await vi.importActual<
    typeof import("@mobile/i18n/messages")
  >("@mobile/i18n/messages");
  const tc = (
    english: string,
    values?: Readonly<Record<string, string | number>>,
  ) => translateCopy(english, state.locale, values);
  return {
    useCopy: () => tc,
    useCopyLine:
      () =>
      (line: {
        text: string;
        values?: Readonly<Record<string, string | number>>;
      }) =>
        tc(line.text, line.values),
    useActiveLocale: () => state.locale,
  };
});

import { mapListCheckToWalletTxRows } from "@mobile/api/walletTransactions";
import { ToastProvider } from "@mobile/components/Toast";
import { WalletTransactions } from "@mobile/screens/CustomerWalletScreen";
import { WalletGuideRowList } from "@mobile/screens/guide/wallet/WalletGuide";

// #3052 — both wallet lists must say why a failed order was not paid, in the
// member's language, and never print the partner's note where the product
// goes. The row has no product title, so its info line is empty and only the
// reason can fill it.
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

const FULL_EN =
  "The store did not confirm this order in its sales report (e.g. cancelled/returned, or another link was clicked before payment)";
const FULL_TH =
  "ร้านค้าไม่พบคำสั่งซื้อนี้ในรายงานยอดขาย (เช่น ยกเลิก/คืนสินค้า หรือมีการคลิกลิงก์อื่นก่อนชำระเงิน)";

function renderList(locale: "en" | "th", rows = rejected()) {
  state.locale = locale;
  return render(
    createElement(
      ToastProvider,
      null,
      createElement(WalletTransactions, { rows }),
    ),
  );
}

function renderGuideList(locale: "en" | "th", rows = rejected()) {
  state.locale = locale;
  return render(
    createElement(
      IntlProvider,
      { locale, messages: {} },
      createElement(
        ToastProvider,
        null,
        createElement(WalletGuideRowList, { rows }),
      ),
    ),
  );
}

beforeEach(() => {
  // scrollIntoView is not implemented by happy-dom; filter resets call it on web.
  Element.prototype.scrollIntoView = vi.fn();
});

describe("legacy wallet list > failed order reason (#3052)", () => {
  it("shows a Thai member the reason in Thai and never the partner's note", () => {
    renderList("th");
    expect(screen.getByText(FULL_TH)).toBeTruthy();
    expect(screen.queryByText(/advertiser report/i)).toBeNull();
  });

  it("shows the plain English reason in English", () => {
    renderList("en");
    expect(screen.getByText(FULL_EN)).toBeTruthy();
    expect(screen.queryByText(/advertiser report/i)).toBeNull();
  });

  it("keeps the product on its own line above the reason", () => {
    renderList("en", rejected({ adv_sub3: "Thick 4-ply tissue paper" }));
    expect(screen.getByText("Thick 4-ply tissue paper")).toBeTruthy();
    expect(screen.getByText(FULL_EN)).toBeTruthy();
  });
});

describe("design-guide wallet list > failed order reason (#3052)", () => {
  it("puts the short Thai reason on the row in the brand's name (owner 2026-11-04), never the partner's note", () => {
    renderGuideList("th");
    const row = screen.getByTestId("guide-wallet-row");
    expect(row.textContent).toContain("Shopee ไม่พบคำสั่งซื้อนี้");
    expect(row.textContent).not.toMatch(/advertiser report/i);
  });

  it("gives the full reason from the brand its own box on the detail sheet, in Thai", async () => {
    renderGuideList("th");
    fireEvent.click(screen.getByTestId("guide-wallet-row"));
    const sheet = await screen.findByTestId("guide-wallet-detail");
    const reason = within(sheet).getByTestId("guide-wallet-failure-reason");
    expect(within(reason).getByText("เหตุผลจาก Shopee")).toBeTruthy();
    expect(within(reason).getByText("ไม่ตรงกับรายงานยอดขายของ Shopee เช่น ยกเลิก คืนสินค้า หรือคลิกลิงก์อื่นก่อนจ่าย")).toBeTruthy();
    expect(sheet.textContent).not.toMatch(/advertiser report/i);
  });

  it("keeps the product on the sheet beside the reason", async () => {
    renderGuideList("en", rejected({ adv_sub3: "Thick 4-ply tissue paper" }));
    fireEvent.click(screen.getByTestId("guide-wallet-row"));
    const sheet = await screen.findByTestId("guide-wallet-detail");
    expect(within(sheet).getByText("Thick 4-ply tissue paper")).toBeTruthy();
    expect(within(sheet).getByText("It didn't match Shopee's sales report, e.g. cancelled, returned, or another link clicked before paying")).toBeTruthy();
  });

  it("shows no reason line for a row the store did not turn down", async () => {
    renderGuideList(
      "en",
      rejected({
        conversion_status: "pending",
        affiliate_remarks: "Wireless Earbuds Pro",
      }),
    );
    fireEvent.click(screen.getByTestId("guide-wallet-row"));
    const sheet = await screen.findByTestId("guide-wallet-detail");
    expect(
      within(sheet).queryByTestId("guide-wallet-failure-reason"),
    ).toBeNull();
    expect(within(sheet).getByText("Wireless Earbuds Pro")).toBeTruthy();
  });
});
