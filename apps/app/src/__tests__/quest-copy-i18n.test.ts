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

describe("quest prize copy follows the quest's own prize list", () => {
  it("ships 'Finish in the top {count} to win cash' in Thai and Vietnamese, with its placeholder", () => {
    // The top-N line counts the quest's paid ranks (production pays the top 5), so the number is a placeholder.
    expect(translateCopy("Finish in the top {count} to win cash", "th")).toBe("ติดอันดับ 1–{count} รับเงินรางวัล");
    expect(translateCopy("Finish in the top {count} to win cash", "vi")).toBe("Vào top {count} để nhận tiền thưởng");
  });
});
