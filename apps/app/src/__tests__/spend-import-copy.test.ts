import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";
import {
  SPEND_IMPORT_STILL_RUNNING,
  spendImportSuccessCopy,
  spendImportUserMessage,
} from "@mobile/spend/spendImportCopy";

describe("spendImportUserMessage", () => {
  it("maps IN_FLIGHT and persist failure to distinct English, translated in TH/VI", () => {
    expect(spendImportUserMessage("IN_FLIGHT")).toBe(
      "An import is already running. Wait a moment, then try again.",
    );
    expect(spendImportUserMessage("PERSIST_FAILED")).toBe(
      "Import failed on our side. Try the same file again.",
    );
    expect(translateCopy(spendImportUserMessage("IN_FLIGHT"), "th")).toBe(
      "กำลังนำเข้าไฟล์อื่นอยู่ รอสักครู่แล้วลองใหม่",
    );
    expect(translateCopy(spendImportUserMessage("PERSIST_FAILED"), "vi")).toBe(
      "Nhập thất bại phía chúng tôi. Hãy thử lại cùng file.",
    );
  });

  it("maps an import interrupted on the server to the same on-our-side copy, not a wrong-file prompt", () => {
    expect(spendImportUserMessage("PARSE_ABORTED")).toBe(
      spendImportUserMessage("PERSIST_FAILED"),
    );
    expect(translateCopy(spendImportUserMessage("PARSE_ABORTED"), "th")).toBe(
      "นำเข้าไม่สำเร็จที่ฝั่งเรา ลองไฟล์เดิมอีกครั้ง",
    );
    expect(translateCopy(spendImportUserMessage("PARSE_ABORTED"), "vi")).toBe(
      "Nhập thất bại phía chúng tôi. Hãy thử lại cùng file.",
    );
  });

  it("maps unreadable parse codes to one CSV re-export prompt", () => {
    expect(spendImportUserMessage("BAD_DATE")).toBe(
      spendImportUserMessage("GOLDEN_SUM_MISMATCH"),
    );
    expect(translateCopy(spendImportUserMessage("BAD_AMOUNT"), "th")).not.toBe(
      spendImportUserMessage("BAD_AMOUNT"),
    );
  });

  it("translates the still-running poll timeout", () => {
    expect(translateCopy(SPEND_IMPORT_STILL_RUNNING, "th")).toBe(
      "ยังนำเข้าอยู่ อยู่หน้านี้ต่อ หรือกลับมาในอีกนาที",
    );
  });

  it("maps OCR empty and bank-link unavailable to distinct copy", () => {
    expect(spendImportUserMessage("SLIP_OCR_EMPTY")).toBe(
      "We could not read an amount from that slip photo. Try a clearer picture.",
    );
    expect(translateCopy(spendImportUserMessage("SLIP_OCR_EMPTY"), "th")).toBe(
      "อ่านยอดเงินจากรูปสลิปนี้ไม่ได้ ลองรูปที่ชัดกว่า",
    );
    expect(
      translateCopy(spendImportUserMessage("BANK_LINK_UNAVAILABLE"), "vi"),
    ).toBe(
      "Bank Open API chưa sẵn sàng. Hãy tải CSV — chúng tôi không hỏi đăng nhập ngân hàng.",
    );
  });
});

describe("spendImportUserMessage > NOT_A_SLIP", () => {
  it("given a file that is not a photograph > then it says so plainly", () => {
    const copy = spendImportUserMessage("NOT_A_SLIP");
    expect(copy).toBe("That is not a slip photo. Take a picture of the slip.");
    expect(copy).not.toBe(spendImportUserMessage("UNKNOWN_MAPPER"));
  });

  it.each(["th", "vi"] as const)(
    "given locale %s > then it is translated",
    (locale) => {
      const copy = spendImportUserMessage("NOT_A_SLIP");
      expect(translateCopy(copy, locale)).not.toBe(copy);
    },
  );
});

describe("spendImportSuccessCopy", () => {
  it("says nothing about skipping when every row landed", () => {
    expect(spendImportSuccessCopy(412, 0)).toEqual({
      text: "Import finished. Your numbers are up to date.",
    });
  });

  /*
   * A skipped row is a row the member believes they imported. The old parser
   * refused the whole file instead, so silence here would be a step backwards.
   */
  it("names the skipped rows so they are not lost quietly", () => {
    expect(spendImportSuccessCopy(412, 3)).toEqual({
      text: "Import finished. {ok} rows added, {skipped} skipped because we could not read them.",
      values: { ok: 412, skipped: 3 },
    });
  });

  it("uses the singular for a single skipped row", () => {
    expect(spendImportSuccessCopy(9, 1)).toEqual({
      text: "Import finished. {ok} rows added, 1 skipped because we could not read it.",
      values: { ok: 9 },
    });
  });

  it("keeps the counts as values so the sentence can be translated", () => {
    const copy = spendImportSuccessCopy(412, 3);
    expect(copy.text).not.toMatch(/412|3 skipped/);
    expect(translateCopy(copy.text, "th", copy.values)).toContain("412");
  });
});

describe("spendImportSuccessCopy translation", () => {
  it("resolves the skipped sentence in Thai and Vietnamese with the counts kept", () => {
    const copy = spendImportSuccessCopy(412, 3);
    const th = translateCopy(copy.text, "th", copy.values);
    const vi = translateCopy(copy.text, "vi", copy.values);
    expect(th).toBe(
      "นำเข้าเสร็จแล้ว เพิ่ม 412 รายการ ข้าม 3 รายการเพราะอ่านไม่ได้",
    );
    expect(vi).toBe(
      "Nhập xong. Đã thêm 412 dòng, bỏ qua 3 dòng vì không đọc được.",
    );
  });
});
