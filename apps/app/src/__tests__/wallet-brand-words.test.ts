import { describe, expect, it } from "vitest";

import { mapListCheckToWalletTxRows, type WalletTxRow } from "@mobile/api/walletTransactions";
import { translateCopy } from "@mobile/i18n/messages";
import {
  WALLET_BRAND_COPY_LIST,
  walletBrandLine,
  walletListLine,
  walletReasonWords,
  walletSheetNote,
  walletStatusWords,
  type WalletWords,
} from "@mobile/screens/guide/wallet/walletBrandWords";

/*
 * The wallet names the brand as the one who decides (owner 2026-11-04): every
 * status, reason and take-back line says which brand did it, in English, Thai
 * and Vietnamese. Rows come from the real list-check mapper, so the reasons
 * are the ones the API sends.
 */
const conversion = (o: Record<string, unknown>) => ({
  conversion_id: 769382029,
  currency: "THB",
  datetime_conversion: "2026-09-20T03:00:00.000Z",
  offer_name_display: "Shopee",
  payoutNew: 120,
  ...o,
});

function rows(o: { conversions?: unknown[]; lines?: unknown[] }): WalletTxRow[] {
  return mapListCheckToWalletTxRows({ allConversions: o.conversions ?? [], partnerReversalLines: o.lines ?? [], withdrawList: [] });
}

const one = (o: Record<string, unknown>) => rows({ conversions: [conversion(o)] })[0]!;
const th = (w: WalletWords | null | undefined) => (w ? translateCopy(w.text, "th", w.values) : null);

describe("Wallet · the brand decides", () => {
  it("status > given a pending order > then it waits for the brand by name", () => {
    expect(th(walletStatusWords(one({ conversion_status: "pending" })))).toBe("รอ Shopee ยืนยัน");
  });

  it("status > given an approved order > then the brand confirmed it and it can be withdrawn", () => {
    expect(th(walletStatusWords(one({ conversion_status: "approved" })))).toBe("Shopee ยืนยันแล้ว · ถอนได้");
  });

  it("status > given a rejected order > then the brand rejected it, with the reason in the owner's words", () => {
    const row = one({ conversion_status: "rejected", rejection_reason_type: "another_link" });
    expect(th(walletStatusWords(row))).toBe("Shopee ปฏิเสธ");
    expect(th(walletListLine(row))).toBe("Shopee พบว่าคำสั่งซื้อของคุณซื้อผ่านลิงก์ของนายหน้าคนอื่น");
    expect(th(walletReasonWords(row)?.detail)).toBe("Shopee นับยอดนี้ให้ลิงก์อื่นที่คุณคลิกล่าสุดก่อนจ่ายเงิน");
  });

  it("reason > given a repeat order > then it says more than 1 order per click, not a repeat", () => {
    const row = one({ conversion_status: "rejected", rejection_reason_type: "repeat" });
    expect(th(walletListLine(row))).toBe("ซื้อสินค้ามากกว่า 1 คำสั่งซื้อ ต่อการคลิกลิงก์ 1 ครั้ง");
    expect(th(walletReasonWords(row)?.detail)).toBe("Shopee ให้เงินคืนเฉพาะคำสั่งซื้อแรกหลังคลิก ซื้อครั้งต่อไปให้คลิกลิงก์ใหม่ทุกครั้ง");
  });

  // #5455, owner wording B (12 Nov 2026): the shop's decision under its own
  // checks. No language names the check (no "fraud" / "ทุจริต" / "gian lận").
  it("reason > given the shop's own decision > then the brand decided, with a chat to know more and no accusation", () => {
    const row = one({ conversion_status: "rejected", rejection_reason_type: "shop_decided" });
    const en = (w: WalletWords | null | undefined) => (w ? translateCopy(w.text, "en", w.values) : null);
    const vi = (w: WalletWords | null | undefined) => (w ? translateCopy(w.text, "vi", w.values) : null);
    expect(th(walletListLine(row))).toBe("Shopee ตัดสินให้คำสั่งซื้อนี้อยู่นอกเงื่อนไขเงินคืน");
    expect(en(walletListLine(row))).toBe("Shopee decided this order is outside its cashback terms");
    expect(th(walletReasonWords(row)?.detail)).toBe("การตัดสินนี้มาจาก Shopee");
    expect(en(walletReasonWords(row)?.detail)).toBe("This decision comes from Shopee");
    const note = walletSheetNote(row);
    expect(note?.testID).toBe("guide-wallet-failure-reason");
    expect(th(note?.chat)).toBe("อยากรู้เพิ่ม ทักเราได้เลย");
    expect(en(note?.chat)).toBe("Want to know more? Chat with us");
    const all = [walletListLine(row), walletReasonWords(row)?.detail, note?.chat, ...(note?.lines ?? [])];
    for (const words of all) {
      for (const text of [en(words), th(words), vi(words)]) {
        expect(text ?? "").not.toMatch(/fraud|ทุจริต|gian lận|unusual|ผิดปกติ/i);
      }
    }
  });

  it("reason > given a reason the brand did not give > then the brand did not confirm it", () => {
    const row = one({ conversion_status: "rejected", rejection_reason_type: "other" });
    expect(th(walletListLine(row))).toBe("Shopee ไม่ยืนยันคำสั่งซื้อนี้");
    expect(walletReasonWords(row)?.detail).toBeNull();
  });

  // Owner rule D1 (12 Nov 2026): no On hold. Our own hold reads Pending.
  it("status > given our own hold the shop did not reject > then it reads as pending, never On hold or the brand's refusal", () => {
    const row = one({ conversion_status: "quarantined", original_conversion_status: "pending" });
    expect(th(walletStatusWords(row))).toBe("รอ Shopee ยืนยัน");
    expect(walletReasonWords(row)).toBeNull();
    expect(walletSheetNote(row)?.testID).toBe("guide-wallet-waiting-note");
  });

  it("take back > given the brand took confirmed cashback back > then the row says the brand's notice and that it cancelled after confirming", () => {
    const row = rows({
      lines: [{ _id: "a1", amount: 50, brand: "Shopee", createdAt: "2026-11-03T03:00:00.000Z", currency: "THB", kind: "take_back", reason_type: "cancelled_or_returned" }],
    }).find((r) => r.partnerNotice)!;
    expect(th(walletBrandLine(row))).toBe("Shopee แจ้ง");
    expect(th(walletListLine(row))).toBe("Shopee ยกเลิกหลังยืนยัน");
    expect(th(walletStatusWords(row))).toBe("Shopee เรียกคืน");
    expect(walletSheetNote(row)?.lines.map(th)).toEqual([
      "Shopee ยกเลิกคำสั่งซื้อนี้หลังยืนยัน เงินคืนส่วนนี้จึงถูกหักออกจากยอดของคุณ",
      "ถ้า Shopee ยืนยันอีกครั้ง เงินคืนจะกลับมาอัตโนมัติ",
    ]);
  });

  it("restore > given the brand confirmed again > then the cashback is back", () => {
    const row = rows({
      lines: [{ _id: "a2", amount: 20, brand: "Shopee", createdAt: "2026-10-30T03:00:00.000Z", currency: "THB", kind: "restore" }],
    }).find((r) => r.partnerNotice)!;
    expect(th(walletListLine(row))).toBe("Shopee ยืนยันอีกครั้ง");
    expect(th(walletStatusWords(row))).toBe("เงินคืนกลับมาแล้ว");
  });

  it("waiting sheet > given a pending order > then it says when it can be withdrawn, that the brand may adjust it, and the brand's right to change its terms", () => {
    expect(walletSheetNote(one({ conversion_status: "pending" }))?.lines.map(th)).toEqual([
      "ถอนได้เมื่อ Shopee ทำเรื่องการจ่ายเงินเสร็จ",
      "Shopee อาจปรับยอดหากยกเลิกหรือคืนสินค้า",
      "Shopee ขอสงวนสิทธิ์ในการเปลี่ยนแปลงอัตราเงินคืน ข้อกำหนดและเงื่อนไข หรือระงับโปรโมชั่น โดยไม่ต้องแจ้งให้ทราบล่วงหน้า",
    ]);
  });

  it("payouts we mint > given a quest prize > then its status word stays as today", () => {
    const row = rows({ conversions: [conversion({ conversion_status: "approved", offer_name: "reward_conversion_quest", offer_name_display: "" })] })[0]!;
    expect(walletStatusWords(row).text).toBe("Success");
    expect(walletSheetNote(row)).toBeNull();
  });

  it("i18n > given every new wallet line > then each has Thai and Vietnamese", () => {
    const missingTh = WALLET_BRAND_COPY_LIST.filter((line) => translateCopy(line, "th") === line);
    const missingVi = WALLET_BRAND_COPY_LIST.filter((line) => translateCopy(line, "vi") === line);
    expect({ missingTh, missingVi }).toEqual({ missingTh: [], missingVi: [] });
  });
});
