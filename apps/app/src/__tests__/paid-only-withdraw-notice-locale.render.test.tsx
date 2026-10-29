import { createElement } from "react";
import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ locale: "en" as "en" | "th" | "vi" }));

// The render harness aliases @mobile/i18n/useCopy to an English passthrough
// (useActiveLocale is "en"), so no screen test can see the member's language.
// Read the shipped catalogs instead, as wallet-failed-order-reason.render.test.tsx
// does, so the Thai and Vietnamese notice is measured, not assumed.
vi.mock("@mobile/i18n/useCopy", async () => {
  const { translateCopy } = await vi.importActual<typeof import("@mobile/i18n/messages")>("@mobile/i18n/messages");
  const tc = (english: string, values?: Readonly<Record<string, string | number>>) =>
    translateCopy(english, state.locale, values);
  return { useCopy: () => tc, useActiveLocale: () => state.locale };
});

import { PaidOnlyWithdrawNotice } from "@mobile/components/PaidOnlyWithdrawNotice";

/**
 * #3107 (founder decision, 29 Oct 2026, option A): the notice shows in the
 * member's language, with the Bangkok day written in that language.
 */
/** 13 Nov 2026 00:00 in Bangkok, as the server sends it (17:00 UTC the day before). */
const CUT_OVER = "2026-11-12T17:00:00.000Z";

afterEach(() => {
  state.locale = "en";
});

describe("#3107 paid-only notice > in the member's language", () => {
  it("PaidOnlyWithdrawNotice > given Thai > then the Thai sentence with the Thai Bangkok date in both places", () => {
    state.locale = "th";
    render(createElement(PaidOnlyWithdrawNotice, { from: CUT_OVER, testID: "notice-th" }));
    const text = screen.getByTestId("notice-th").textContent ?? "";
    expect(text).toContain("ตั้งแต่วันที่");
    expect(text.split("พฤศจิกายน").length - 1).toBe(2);
    expect(text.split("2569").length - 1).toBe(2);
    expect(text).not.toContain("November");
  });

  it("PaidOnlyWithdrawNotice > given Vietnamese > then the Vietnamese sentence with the Bangkok date in both places", () => {
    state.locale = "vi";
    render(createElement(PaidOnlyWithdrawNotice, { from: CUT_OVER, testID: "notice-vi" }));
    const text = screen.getByTestId("notice-vi").textContent ?? "";
    expect(text).toContain("Từ ngày");
    expect(text.split("2026").length - 1).toBe(2);
    expect(text).not.toContain("November");
  });
});
