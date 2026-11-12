import { createElement } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

/*
 * The wallet list and its order sheet name the brand as the one who decides
 * (owner 2026-11-04), measured in Thai from the shipped catalogs.
 */
const state = vi.hoisted(() => ({ openUrl: vi.fn() }));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "th-TH", languageCode: "th" }],
}));

vi.mock("@mobile/i18n/useCopy", async () => {
  const { translateCopy } = await vi.importActual<typeof import("@mobile/i18n/messages")>("@mobile/i18n/messages");
  const tc = (english: string, values?: Readonly<Record<string, string | number>>) => translateCopy(english, "th", values);
  return {
    useActiveLocale: () => "th",
    useCopy: () => tc,
    useCopyLine: () => (line: { text: string; values?: Readonly<Record<string, string | number>> }) => tc(line.text, line.values),
  };
});

vi.mock("@mobile/components/openExternalUrl", () => ({ openExternalUrl: state.openUrl }));

import { mapListCheckToWalletTxRows } from "@mobile/api/walletTransactions";
import { ToastProvider } from "@mobile/components/Toast";
import { WalletGuideRowList } from "@mobile/screens/guide/wallet/WalletGuide";

const conversion = (o: Record<string, unknown>) => ({
  conversion_id: 769382029,
  currency: "THB",
  datetime_conversion: "2026-09-20T03:00:00.000Z",
  offer_name_display: "Shopee",
  payoutNew: 120,
  ...o,
});

function renderRows(conversions: unknown[], lines: unknown[] = []) {
  const rows = mapListCheckToWalletTxRows({ allConversions: conversions, partnerReversalLines: lines, withdrawList: [] });
  return render(createElement(ToastProvider, null, createElement(WalletGuideRowList, { rows })));
}

describe("Wallet · the brand decides (on screen)", () => {
  it("list > given a rejected order > then the row says why in the brand's name and that the brand rejected it", () => {
    renderRows([conversion({ conversion_status: "rejected", rejection_reason_type: "another_link" })]);
    const row = screen.getByTestId("guide-wallet-row");
    expect(row.textContent).toContain("Shopee พบว่าคำสั่งซื้อของคุณซื้อผ่านลิงก์ของนายหน้าคนอื่น");
    expect(row.textContent).toContain("Shopee ปฏิเสธ");
  });

  it("sheet > given a rejected order > then the reason from the brand, the next-time tip and Chat with us show", () => {
    renderRows([conversion({ conversion_status: "rejected", rejection_reason_type: "another_link" })]);
    fireEvent.click(screen.getByTestId("guide-wallet-row"));
    const note = screen.getByTestId("guide-wallet-failure-reason");
    expect(note.textContent).toContain("เหตุผลจาก Shopee");
    expect(note.textContent).toContain("Shopee นับยอดนี้ให้ลิงก์อื่นที่คุณคลิกล่าสุดก่อนจ่ายเงิน");
    expect(note.textContent).toContain("ครั้งหน้า: เปิดร้านจาก GoGoCash แล้วซื้อให้จบในครั้งเดียว");
    fireEvent.click(within(note).getByRole("link", { name: "คิดว่าไม่ถูกต้อง? แชทกับเรา" }));
    expect(state.openUrl).toHaveBeenCalledTimes(1);
  });

  it("list and sheet > given a pending order > then it waits for the brand, and the sheet carries the brand's rules", () => {
    renderRows([conversion({ conversion_status: "pending" })]);
    expect(screen.getByTestId("guide-wallet-row").textContent).toContain("รอ Shopee ยืนยัน");
    fireEvent.click(screen.getByTestId("guide-wallet-row"));
    const note = screen.getByTestId("guide-wallet-waiting-note");
    expect(note.textContent).toContain("Shopee อาจปรับยอดหากยกเลิกหรือคืนสินค้า");
    expect(note.textContent).toContain("Shopee ขอสงวนสิทธิ์");
  });

  // Owner rule D1 (12 Nov 2026): no On hold. Our own hold reads Pending.
  it("sheet > given our own hold the shop did not reject > then it reads as pending, with no On hold and no brand reason", () => {
    renderRows([conversion({ conversion_status: "quarantined", original_conversion_status: "pending" })]);
    expect(screen.getByTestId("guide-wallet-row").textContent).toContain("รอ Shopee ยืนยัน");
    expect(screen.getByTestId("guide-wallet-row").textContent).not.toContain("ระงับไว้ตรวจสอบ");
    fireEvent.click(screen.getByTestId("guide-wallet-row"));
    expect(screen.getByTestId("guide-wallet-waiting-note")).toBeTruthy();
    expect(screen.queryByTestId("guide-wallet-on-hold-note")).toBeNull();
    expect(screen.queryByTestId("guide-wallet-failure-reason")).toBeNull();
  });

  it("take back > given the brand took confirmed cashback back > then the row and sheet say so in the brand's name", () => {
    renderRows([], [{ _id: "a1", amount: 50, brand: "Shopee", createdAt: "2026-11-03T03:00:00.000Z", currency: "THB", kind: "take_back", reason_type: "cancelled_or_returned" }]);
    const row = screen.getByTestId("guide-wallet-row");
    expect(row.textContent).toContain("Shopee แจ้ง");
    expect(row.textContent).toContain("Shopee ยกเลิกหลังยืนยัน");
    expect(row.textContent).toContain("Shopee เรียกคืน");
    fireEvent.click(row);
    const note = screen.getByTestId("guide-wallet-partner-notice");
    expect(note.textContent).toContain("ทำไมถูกเรียกคืน");
    expect(note.textContent).toContain("ถ้า Shopee ยืนยันอีกครั้ง เงินคืนจะกลับมาอัตโนมัติ");
  });
});
