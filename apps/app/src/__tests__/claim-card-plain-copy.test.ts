import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { webMissingOrdersPage } from "@mobile/design/webDesignParity";
import { translateCopy } from "@mobile/i18n/messages";

/*
 * The missing-order claim card's unclear lines, rewritten in plain words. Each
 * English line below is the catalogue key for its Thai and Vietnamese values, so
 * it must match the call site and the mobile-overlay en value exactly:
 * translateCopy() finds Thai and Vietnamese by the English text.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const read = (relativePath: string) =>
  fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");

const GUIDE = "src/screens/guide/missing/MissingFillGuide.tsx";

const PLAIN_COPY = [
  {
    en: "Only completed purchases earn cashback. Clicks, app downloads and installs don't, so they can't be reported.",
    th: "รับเงินคืนได้เฉพาะคำสั่งซื้อที่สำเร็จเท่านั้น การคลิกลิงก์ การดาวน์โหลด หรือการติดตั้งแอป ไม่ได้รับเงินคืนและแจ้งไม่ได้",
    vi: "Chỉ đơn hàng mua thành công mới được hoàn tiền. Lượt nhấp, tải hoặc cài đặt ứng dụng không được hoàn tiền nên không thể báo cáo.",
  },
  {
    en: "One visit from GoGoCash tracks one order. Before your next order, start from GoGoCash again, or it may not earn cashback.",
    th: "เข้าร้านผ่าน GoGoCash 1 ครั้ง บันทึกเงินคืนได้ 1 คำสั่งซื้อ ก่อนสั่งซื้อครั้งถัดไป กรุณาเริ่มจาก GoGoCash อีกครั้ง ไม่เช่นนั้นอาจไม่ได้รับเงินคืน",
    vi: "Mỗi lần vào cửa hàng từ GoGoCash chỉ ghi nhận một đơn hàng. Trước đơn hàng tiếp theo, hãy bắt đầu lại từ GoGoCash, nếu không đơn hàng có thể không được hoàn tiền.",
  },
  {
    en: "Only completed purchases count",
    th: "นับเฉพาะคำสั่งซื้อที่สำเร็จ",
    vi: "Chỉ tính đơn hàng mua thành công",
  },
  {
    en: "Clicks, app downloads and installs earn no cashback",
    th: "การคลิกลิงก์ การดาวน์โหลด หรือการติดตั้งแอป ไม่ได้รับเงินคืน",
    vi: "Lượt nhấp, tải hoặc cài đặt ứng dụng không được hoàn tiền",
  },
  {
    en: "One visit tracks one order. Start from GoGoCash again before each new order",
    th: "เข้าร้าน 1 ครั้ง บันทึกได้ 1 คำสั่งซื้อ เริ่มจาก GoGoCash ใหม่ก่อนสั่งซื้อทุกครั้ง",
    vi: "Mỗi lần vào chỉ ghi nhận một đơn. Hãy bắt đầu lại từ GoGoCash trước mỗi đơn hàng mới",
  },
];

describe("claim card plain copy", () => {
  it.each(PLAIN_COPY)("translates $en", ({ en, th, vi }) => {
    expect(translateCopy(en, "th")).toBe(th);
    expect(translateCopy(en, "vi")).toBe(vi);
  });

  it("renders each line with exactly its catalogue English", () => {
    const [rule, reorder, guideTitle, guideSub, guideStart] = PLAIN_COPY;
    expect(webMissingOrdersPage.submitNotice.rules).toContain(rule.en);
    expect(read("src/screens/CustomerMissingOrdersScreen.tsx")).toContain(
      `"${reorder.en}"`,
    );
    const guide = read(GUIDE);
    for (const { en } of [guideTitle, guideSub, guideStart]) {
      expect(guide).toContain(`tc("${en}")`);
    }
  });

  it("keeps CPC out of the rules notice", () => {
    const rules = webMissingOrdersPage.submitNotice.rules;
    expect(rules.filter((rule) => rule.includes("CPC"))).toEqual([]);
  });

  it("keeps CPC and Reordering out of the rules sheet source", () => {
    const lines = read(GUIDE).split("\n");
    expect(lines.filter((line) => /CPC|Reordering/.test(line))).toEqual([]);
  });
});
