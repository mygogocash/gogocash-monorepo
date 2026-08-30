import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";
import {
  SPEND_IMPORT_STILL_RUNNING,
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
    expect(translateCopy(spendImportUserMessage("BANK_LINK_UNAVAILABLE"), "vi")).toBe(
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
