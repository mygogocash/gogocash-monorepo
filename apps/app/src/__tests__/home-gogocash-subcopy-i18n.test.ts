import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";

/*
 * The Home greeting's line under the member's name reads "Earn cashback with
 * GoGoCash" (owner, 2026-10-22; was "with GoGoLink"). Translation is keyed by
 * the English text, so a reword without th and vi would silently show English.
 */
describe("Home greeting subcopy > translations", () => {
  it("translates to Thai", () => {
    expect(translateCopy("Earn cashback with GoGoCash", "th")).toBe("รับเงินคืนด้วย GoGoCash");
  });

  it("translates to Vietnamese", () => {
    expect(translateCopy("Earn cashback with GoGoCash", "vi")).toBe("Nhận hoàn tiền với GoGoCash");
  });
});
