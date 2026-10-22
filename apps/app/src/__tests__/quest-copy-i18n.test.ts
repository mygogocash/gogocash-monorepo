import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";

/*
 * GoGoQuest copy changed on 2026-10-22 (owner): the "How to earn points"
 * headline is "1 Baht" + "= 1 Point" (was "Shop 1 baht" + "= 1 point"), and
 * the Leaderboard says "reward" where it said "prize". Translation is keyed by
 * the English text, so these pin th and vi for the new English.
 */
describe("Quest copy (points headline, rewards) > translations", () => {
  it.each([
    ["1 Baht", "1 บาท", "1 baht"],
    ["= 1 Point", "= 1 คะแนน", "= 1 điểm"],
    ["Rewards by rank", "รางวัลตามอันดับ", "Phần thưởng theo hạng"],
    ["{points} points · reward {prize} baht", "{points} คะแนน · รางวัล {prize} บาท", "{points} điểm · thưởng {prize} baht"],
  ])("%s > th and vi", (english, th, vi) => {
    expect(translateCopy(english, "th")).toBe(th);
    expect(translateCopy(english, "vi")).toBe(vi);
  });
});
