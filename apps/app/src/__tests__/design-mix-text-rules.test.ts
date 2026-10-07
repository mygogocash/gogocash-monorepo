import { describe, expect, it } from "vitest";

import {
  applyDesignMixTextRules,
  designMixTextKind,
  designMixTextSize,
} from "@mobile/design/designMixType";

describe("designMixTextSize (bank sizes, even numbers, owner 2026-10-07)", () => {
  it("given an odd size > then it drops to the even size below", () => {
    expect([13, 15, 17, 19].map((size) => designMixTextSize(size))).toEqual([12, 14, 16, 18]);
  });

  it("given an even size of 12 or more > then it stays", () => {
    expect([12, 16, 20, 22, 28, 34].map((size) => designMixTextSize(size))).toEqual([12, 16, 20, 22, 28, 34]);
  });

  it("given anything under 12 > then it rises to 12, the smallest text outside the tab bar", () => {
    expect([8, 9, 10, 10.5, 11, 11.6].map((size) => designMixTextSize(size))).toEqual([12, 12, 12, 12, 12, 12]);
  });

  it("given a tab bar word > then 10 and under is 10, iPhone's tab-bar size", () => {
    expect([8, 9, 10].map((size) => designMixTextSize(size, "tabBar"))).toEqual([10, 10, 10]);
  });

  it("given a scaled size with decimals > then it drops to the even size below", () => {
    expect(designMixTextSize(13.6)).toBe(12);
  });
});

describe("applyDesignMixTextRules (lighter look, owner 2026-10-07)", () => {
  it("given Heavy or Black > then it becomes Bold", () => {
    expect(applyDesignMixTextRules({ fontSize: 20, fontWeight: "800" })).toMatchObject({ fontWeight: "700" });
    expect(applyDesignMixTextRules({ fontSize: 20, fontWeight: 900 })).toMatchObject({ fontWeight: "700" });
  });

  it("given Bold > then it stays Bold (titles, buttons, money)", () => {
    expect(applyDesignMixTextRules({ fontSize: 17, fontWeight: "700" })).toMatchObject({ fontSize: 16, fontWeight: "700" });
  });

  it("given SemiBold or Medium up to 16 > then it becomes Regular", () => {
    expect(applyDesignMixTextRules({ fontSize: 14, fontWeight: "600" })).toMatchObject({ fontWeight: "400" });
    expect(applyDesignMixTextRules({ fontSize: 12, fontWeight: "500" })).toMatchObject({ fontWeight: "400" });
  });

  it("given a grey helper line up to 16 > then it becomes Light", () => {
    expect(applyDesignMixTextRules({ fontSize: 14, fontWeight: "500", color: "#9AA3A0" })).toMatchObject({ fontWeight: "300" });
    expect(applyDesignMixTextRules({ fontSize: 12, fontWeight: "500", color: "rgba(232, 236, 234, 0.72)" })).toMatchObject({ fontWeight: "300" });
    expect(applyDesignMixTextRules({ fontSize: 13, color: "#7F7F7F" })).toMatchObject({ fontWeight: "300" });
  });

  it("given grey text that is Bold or big > then it is not made Light", () => {
    expect(applyDesignMixTextRules({ fontSize: 14, fontWeight: "700", color: "#9AA3A0" })).toMatchObject({ fontWeight: "700" });
    expect(applyDesignMixTextRules({ fontSize: 20, fontWeight: "400", color: "#9AA3A0" })).toMatchObject({ fontWeight: "400" });
  });

  it("given full-colour text with no weight > then the weight is left alone", () => {
    expect(applyDesignMixTextRules({ fontSize: 13, color: "#E8ECEA" })).not.toHaveProperty("fontWeight");
  });
});

describe("designMixTextKind (owner, 2026-10-07: one size ladder for words, one for numbers)", () => {
  it("given money, scores, percents, ranks and masked numbers > then it is a number", () => {
    for (const text of ["160", "0.00", "3,180.24", "0.00 THB", "15%", "+50", "฿120", "12th", "•••• 7890", "***0001", "1,250"]) {
      expect(designMixTextKind(text)).toBe("number");
    }
  });

  it("given words, or words with numbers in them > then it is words", () => {
    for (const text of ["Mock User", "สวัสดี!", "3 เมนู", "1. บทนำ", "Last Updated: 28 Mar 2026 07:00", "Shop GoGoCash"]) {
      expect(designMixTextKind(text)).toBe("words");
    }
  });

  it("given only emoji or a flag > then it is an emoji icon", () => {
    for (const text of ["📂", "🇹🇭", "✈️", "🔥"]) expect(designMixTextKind(text)).toBe("emoji");
  });

  it("given no plain text > then it counts as words", () => {
    expect(designMixTextKind(null)).toBe("words");
    expect(designMixTextKind("")).toBe("words");
  });
});

describe("applyDesignMixTextRules: one ladder for the whole app (owner, 2026-10-07)", () => {
  it("given words bigger than 16 > then they draw 16, the title size", () => {
    for (const size of [18, 20, 22, 28]) {
      expect(applyDesignMixTextRules({ fontSize: size }).fontSize).toBe(16);
    }
  });

  it("given the Home greeting > then it keeps 22 (owner's choice)", () => {
    expect(applyDesignMixTextRules({ fontSize: 22 }, "greeting").fontSize).toBe(22);
  });

  it("given numbers > then they snap to 16 in lists, 20 for stats, 28 for key amounts, 34 at most", () => {
    const sizes = [12, 14, 16, 17, 18, 20, 22, 24, 28, 30, 34, 40, 44, 72];
    expect(sizes.map((size) => applyDesignMixTextRules({ fontSize: size }, "text", "number").fontSize)).toEqual([
      12, 14, 16, 16, 16, 20, 20, 28, 28, 28, 34, 34, 34, 34,
    ]);
  });

  it("given an emoji icon > then its style is left alone", () => {
    const style = { fontSize: 34, lineHeight: 34, letterSpacing: 1 };
    expect(applyDesignMixTextRules(style, "text", "emoji")).toEqual(style);
  });

  it("given a SemiBold or Medium heading bigger than 16 > then it becomes Bold", () => {
    expect(applyDesignMixTextRules({ fontSize: 22, fontWeight: "600" })).toMatchObject({ fontSize: 16, fontWeight: "700" });
    expect(applyDesignMixTextRules({ fontSize: 20, fontWeight: "500" })).toMatchObject({ fontWeight: "700" });
  });

  it("given a big Regular name > then it stays Regular", () => {
    expect(applyDesignMixTextRules({ fontSize: 20, fontWeight: "400" })).toMatchObject({ fontSize: 16, fontWeight: "400" });
  });

  it("given any size on the ladder > then the line height is fixed for that size (iPhone rule, room for Thai marks)", () => {
    const pairs = [[10, "tabBar"], [12, "text"], [14, "text"], [16, "text"], [22, "greeting"]] as const;
    expect(pairs.map(([size, role]) => applyDesignMixTextRules({ fontSize: size, lineHeight: size }, role).lineHeight)).toEqual([
      14, 16, 20, 22, 28,
    ]);
    expect([20, 28, 34].map((size) => applyDesignMixTextRules<Record<string, unknown>>({ fontSize: size }, "text", "number").lineHeight)).toEqual([24, 34, 40]);
  });

  it("given text with no size of its own > then no line height is set (it inherits)", () => {
    expect(applyDesignMixTextRules({ color: "#E8ECEA" })).not.toHaveProperty("lineHeight");
  });

  it("given a text field > then its size follows the ladder but its line height is left alone", () => {
    expect(applyDesignMixTextRules({ fontSize: 17, lineHeight: 30 }, "input")).toMatchObject({ fontSize: 16, lineHeight: 30 });
  });

  it("given stretched words > then the letters sit at normal spacing", () => {
    expect(applyDesignMixTextRules({ fontSize: 12, letterSpacing: 0.8 })).toMatchObject({ letterSpacing: 0 });
  });

  it("given a masked card number > then its spacing stays", () => {
    expect(applyDesignMixTextRules({ fontSize: 28, letterSpacing: 3 }, "text", "number")).toMatchObject({ letterSpacing: 3 });
  });

  it("given ALL CAPS > then the words keep their own case (iPhone style)", () => {
    expect(applyDesignMixTextRules({ fontSize: 12, textTransform: "uppercase" })).toMatchObject({ textTransform: "none" });
  });

  it("given a big grey heading > then the Light rule still only touches small helper lines", () => {
    expect(applyDesignMixTextRules({ fontSize: 20, fontWeight: "400", color: "#9AA3A0" })).toMatchObject({ fontWeight: "400" });
  });

  it("given a one-line text with its own tighter line > then the line is not made taller (its box stays the same)", () => {
    expect(applyDesignMixTextRules({ fontSize: 16, lineHeight: 20 }, "text", "words", 1)).toMatchObject({ lineHeight: 20 });
  });

  it("given a one-line text that shrinks to 16 > then its line shrinks to 22 with it", () => {
    expect(applyDesignMixTextRules({ fontSize: 28, lineHeight: 30 }, "text", "words", 1)).toMatchObject({ fontSize: 16, lineHeight: 22 });
  });

  it("given a one-line text with no line of its own > then none is added", () => {
    expect(applyDesignMixTextRules({ fontSize: 14 }, "text", "words", 1)).not.toHaveProperty("lineHeight");
  });
});
