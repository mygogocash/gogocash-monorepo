import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";
import {
  QUEST_DAILY_RESET_TEMPLATE,
  QUEST_DAY_ROLLOVER_UTC_MINUTES,
  deviceUtcOffsetMinutes,
  formatQuestDailyResetTime,
} from "@mobile/quest/questDailyReset";

// Quest days are enum-locked to Asia/Bangkok (fixed UTC+07:00, no DST) across the
// API, the schemas, the contract and the client mirror. The rollover instant is
// therefore always 17:00 UTC. Markets off UTC+7 see it at a local wall-clock time
// that is NOT midnight — PH (UTC+8) rolls over at 01:00. #1898 ships a copy string
// stating the real local time instead of refactoring six layers of enum.
describe("quest daily reset time", () => {
  it("pins the rollover to Asia/Bangkok midnight expressed in UTC", () => {
    expect(QUEST_DAY_ROLLOVER_UTC_MINUTES).toBe(17 * 60);
  });

  it("reads 1:00 AM in the Philippines (UTC+8) — the #1898 accepted offset", () => {
    expect(formatQuestDailyResetTime(480)).toBe("1:00 AM");
  });

  it("reads midnight in Thailand and Vietnam (UTC+7)", () => {
    expect(formatQuestDailyResetTime(420)).toBe("12:00 AM");
  });

  it("handles offsets that are not whole hours", () => {
    // India, UTC+5:30 — rollover lands the previous evening.
    expect(formatQuestDailyResetTime(330)).toBe("10:30 PM");
  });

  it("handles UTC and negative offsets without wrapping past the day", () => {
    expect(formatQuestDailyResetTime(0)).toBe("5:00 PM");
    // US Pacific standard time, UTC-8.
    expect(formatQuestDailyResetTime(-480)).toBe("9:00 AM");
  });

  it("derives the device offset with the sign users expect (east of UTC is positive)", () => {
    // getTimezoneOffset() is inverted by design; the helper must un-invert it so
    // callers never have to remember that trap.
    const instant = new Date("2026-08-16T05:00:00.000Z");
    expect(deviceUtcOffsetMinutes(instant)).toBe(-instant.getTimezoneOffset());
  });

  it("ships the reset copy through the catalog in all three locales", () => {
    expect(translateCopy(QUEST_DAILY_RESET_TEMPLATE, "en")).toBe(
      QUEST_DAILY_RESET_TEMPLATE,
    );
    // A missing catalog entry falls back to the English input, so an untranslated
    // string would silently pass an equality check — assert the locales diverge.
    expect(translateCopy(QUEST_DAILY_RESET_TEMPLATE, "th")).not.toBe(
      QUEST_DAILY_RESET_TEMPLATE,
    );
    expect(translateCopy(QUEST_DAILY_RESET_TEMPLATE, "vi")).not.toBe(
      QUEST_DAILY_RESET_TEMPLATE,
    );
  });

  it("keeps the {time} placeholder intact in every locale", () => {
    for (const locale of ["en", "th", "vi"] as const) {
      expect(translateCopy(QUEST_DAILY_RESET_TEMPLATE, locale)).toContain(
        "{time}",
      );
    }
  });
});
