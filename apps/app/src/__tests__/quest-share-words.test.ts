import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";
import { QUEST_SHARE_COPY as COPY } from "@mobile/screens/guide/quest/questShareCopy";

/* GoGoQuest's share sheet (owner, 2026-10-18): every line reads in Thai and Vietnamese, none left in English. */
describe("quest share sheet · words", () => {
  const thai = (english: string, values?: Record<string, string | number>) => translateCopy(english, "th", values);
  const vietnamese = (english: string) => translateCopy(english, "vi");

  it("words > given Thai > the sheet reads naturally, figures filled", () => {
    expect(thai(COPY.inviteTab)).toBe("ชวนเพื่อน");
    expect(thai(COPY.questTab)).toBe("แชร์เควสต์นี้");
    expect(thai(COPY.rewardPoints, { points: 50 })).toBe("คุณได้ +50 คะแนน · เพื่อนได้เงินคืนเต็มจำนวน");
    expect(thai(COPY.rewardFriend)).toBe("เพื่อนได้เงินคืนเต็มจำนวน");
    expect(thai(COPY.roundTitle)).toBe("เพื่อนที่ชวนในรอบนี้");
    expect(thai(COPY.joined)).toBe("เข้าร่วมแล้ว");
    expect(thai(COPY.shopped)).toBe("ช้อปแล้ว");
    expect(thai(COPY.addRank)).toBe("ใส่อันดับของฉัน");
    expect(thai(COPY.rankLine, { rank: 8 })).toBe("ตอนนี้ฉันอยู่อันดับ 8");
    expect(thai(COPY.roundEnds, { date: "31 ต.ค." })).toBe("จบรอบ 31 ต.ค.");
    expect(thai(COPY.questMessage, { date: "31 ต.ค." })).toBe("ช้อปรับเงินคืน สะสมคะแนน แล้วมาแข่งไต่อันดับกับฉันใน GoGoQuest จบรอบ 31 ต.ค.");
  });

  it("words > given Vietnamese > no line is left in English", () => {
    for (const english of Object.values(COPY)) {
      expect(vietnamese(english), english).not.toBe(english);
    }
  });
});
