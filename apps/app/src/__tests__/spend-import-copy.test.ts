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
});
