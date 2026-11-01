import { describe, expect, it } from "vitest";

import { REFERRAL_SHIPPED_COPY } from "@/lib/referralProgrammeCopy";

import {
  cardNotice,
  cardPreview,
  changedLines,
  draftFromCopy,
  lineErrorsFrom,
  lineMessage,
  otherPageFacts,
  parseReferralOffer,
  previewWords,
  readRefused,
  saveBody,
  saveProblems,
} from "./referralOfferModel";

const SERVER_READ = {
  referral_bonus_percent: 15,
  copy: { cash_lead_en: "of what your friend earns back" },
  reward: {
    inviter_reward_percent: 15,
    inviter_max_cap: 0,
    inviter_max_conversions: 10,
    friend_purchase_window_days: 90,
    referral_bonus_enabled: true,
  },
  errors: [{ field: "cash_lead_th", reason: "Write the Thai too." }],
};

describe("parseReferralOffer", () => {
  it("reads the rate, the three numbers, the stored words and the server's line errors", () => {
    const read = parseReferralOffer(SERVER_READ);
    expect(read.percent).toBe(15);
    expect(read.firstPurchases).toBe(10);
    expect(read.windowDays).toBe(90);
    expect(read.bonusOn).toBe(true);
    expect(read.copy).toEqual({
      cash_lead_en: "of what your friend earns back",
    });
    expect(read.errors).toEqual([
      { field: "cash_lead_th", reason: "Write the Thai too." },
    ]);
  });

  it("keeps a number the answer does not carry as null, never 0", () => {
    const read = parseReferralOffer({
      referral_bonus_percent: 15,
      copy: {},
      reward: { inviter_max_conversions: 10 },
      errors: [],
    });
    expect(read.windowDays).toBeNull();
    expect(read.bonusOn).toBeNull();
    expect(parseReferralOffer(null).percent).toBeNull();
  });

  it("reads the rate from the top-level answer first, then from the reward settings", () => {
    expect(
      parseReferralOffer({
        referral_bonus_percent: 12,
        reward: { inviter_reward_percent: 15 },
      }).percent,
    ).toBe(12);
    expect(
      parseReferralOffer({ reward: { inviter_reward_percent: 15 } }).percent,
    ).toBe(15);
  });

  it("drops a stored value that is not text, and an error with no reason", () => {
    const read = parseReferralOffer({
      copy: { cash_tag_en: 12, cash_tag_th: "ได้ตลอด", other: "x" },
      errors: [{ field: "cash_tag_en" }, "nope"],
    });
    expect(read.copy).toEqual({ cash_tag_th: "ได้ตลอด" });
    expect(read.errors).toEqual([]);
  });
});

describe("draftFromCopy", () => {
  it("fills every box: the stored sentence, else the app's own", () => {
    const draft = draftFromCopy({
      cash_lead_en: "  custom lead  ",
      cash_lead_th: "ของเพื่อน",
    });
    expect(draft.cash_lead_en).toBe("  custom lead  ");
    expect(draft.cash_lead_th).toBe("ของเพื่อน");
    expect(draft.cash_body_en).toBe(REFERRAL_SHIPPED_COPY.cash_body_en);
    expect(draft.cash_body_th).toBe(REFERRAL_SHIPPED_COPY.cash_body_th);
    expect(Object.keys(draft)).toHaveLength(8);
  });

  it("opens stored spaces on the app's own sentence, as the app serves it", () => {
    const draft = draftFromCopy({ cash_tag_en: "   ", cash_tag_th: " " });
    expect(draft.cash_tag_en).toBe(REFERRAL_SHIPPED_COPY.cash_tag_en);
    expect(draft.cash_tag_th).toBe(REFERRAL_SHIPPED_COPY.cash_tag_th);
  });

  it("opens half a stored pair as stored: the stored half, and the other box empty", () => {
    const english = draftFromCopy({ cash_tag_en: "Every time" });
    expect(english.cash_tag_en).toBe("Every time");
    expect(english.cash_tag_th).toBe("");
    const thai = draftFromCopy({ cash_fine_th: "นับ {limit} คำสั่งซื้อแรก" });
    expect(thai.cash_fine_en).toBe("");
    expect(thai.cash_fine_th).toBe("นับ {limit} คำสั่งซื้อแรก");
  });
});

describe("changedLines", () => {
  it("counts lines, not boxes, and ignores spaces at the ends", () => {
    const saved = draftFromCopy({});
    expect(changedLines(saved, saved)).toBe(0);
    const draft = {
      ...saved,
      cash_body_en: `${saved.cash_body_en}  `,
      cash_fine_en: "Counts on the first {limit} purchases.",
      cash_fine_th: "นับ {limit} คำสั่งซื้อแรก",
    };
    expect(changedLines(draft, saved)).toBe(1);
  });
});

describe("saveBody", () => {
  it("sends all eight boxes and never a number", () => {
    const saved = draftFromCopy({});
    const body = saveBody(saved, {});
    expect(Object.keys(body).sort()).toEqual(
      Object.keys(REFERRAL_SHIPPED_COPY).sort(),
    );
    expect(Object.values(body).every((value) => value === "")).toBe(true);
  });

  it("a changed line sends both languages, the untouched one included", () => {
    const saved = draftFromCopy({});
    const draft = { ...saved, cash_lead_en: " of your friend's cashback " };
    const body = saveBody(draft, {});
    expect(body.cash_lead_en).toBe("of your friend's cashback");
    expect(body.cash_lead_th).toBe(REFERRAL_SHIPPED_COPY.cash_lead_th);
  });

  it("a line put back to the app's own words, or emptied, stores nothing", () => {
    const stored = {
      cash_tag_en: "Every time",
      cash_tag_th: "ทุกครั้ง",
    };
    const saved = draftFromCopy(stored);
    const draft = {
      ...saved,
      cash_tag_en: REFERRAL_SHIPPED_COPY.cash_tag_en,
      cash_tag_th: "",
    };
    const body = saveBody(draft, stored);
    expect(body.cash_tag_en).toBe("");
    expect(body.cash_tag_th).toBe("");
  });

  it("an untouched line sends what is stored, trimmed", () => {
    const stored = { cash_tag_en: " Every time ", cash_tag_th: "ทุกครั้ง" };
    const saved = draftFromCopy(stored);
    const draft = { ...saved, cash_fine_en: "Counts on {limit} buys." };
    const body = saveBody(draft, stored);
    expect(body.cash_tag_en).toBe("Every time");
    expect(body.cash_tag_th).toBe("ทุกครั้ง");
    expect(body.cash_fine_th).toBe(REFERRAL_SHIPPED_COPY.cash_fine_th);
  });

  it("English left as the app's, Thai rewritten: both go, the Thai as typed", () => {
    const saved = draftFromCopy({});
    const draft = {
      ...saved,
      cash_lead_th: " ของเงินคืนเพื่อน ทุกครั้งที่ซื้อ ",
    };
    const body = saveBody(draft, {});
    expect(body.cash_lead_en).toBe(REFERRAL_SHIPPED_COPY.cash_lead_en);
    expect(body.cash_lead_th).toBe("ของเงินคืนเพื่อน ทุกครั้งที่ซื้อ");
  });

  it("an untouched line stored in the app's own words goes back unchanged, so the trail records only what changed", () => {
    const stored = {
      cash_tag_en: REFERRAL_SHIPPED_COPY.cash_tag_en,
      cash_tag_th: REFERRAL_SHIPPED_COPY.cash_tag_th,
    };
    const draft = {
      ...draftFromCopy(stored),
      cash_lead_en: "of what your friend earns back",
    };
    const body = saveBody(draft, stored);
    expect(body.cash_tag_en).toBe(REFERRAL_SHIPPED_COPY.cash_tag_en);
    expect(body.cash_tag_th).toBe(REFERRAL_SHIPPED_COPY.cash_tag_th);
    expect(body.cash_lead_en).toBe("of what your friend earns back");
  });

  it("half a stored pair is never completed behind the operator's back: it needs fixing before any save", () => {
    const stored = { cash_tag_en: "Every time" };
    const draft = {
      ...draftFromCopy(stored),
      cash_lead_en: "of what your friend earns back",
    };
    const body = saveBody(draft, stored);
    expect(body.cash_tag_en).toBe("Every time");
    expect(body.cash_tag_th).toBe("");
    expect(Object.keys(saveProblems(body))).toEqual(["cash_tag_th"]);
  });
});

describe("saveProblems and lineMessage", () => {
  it("a line that lost {percent} blocks the save", () => {
    const saved = draftFromCopy({});
    const draft = {
      ...saved,
      cash_body_en: "You get a share of what they earned.",
    };
    const problems = saveProblems(saveBody(draft, {}));
    expect(Object.keys(problems)).toEqual(["cash_body_en"]);
  });

  it("the kit already says a locked word is missing, so the line adds nothing", () => {
    const saved = draftFromCopy({});
    const draft = {
      ...saved,
      cash_body_en: "You get a share of what they earned.",
    };
    const problems = saveProblems(saveBody(draft, {}));
    expect(
      lineMessage("cash_body_en", draft, saved, problems, null, []),
    ).toBeNull();
  });

  it("an emptied box on a line with a locked word still says to write it", () => {
    const stored = {
      cash_body_en: "You get {percent}% of their cashback.",
      cash_body_th: "คุณได้ {percent}% ของเงินคืนเพื่อน",
    };
    const saved = draftFromCopy(stored);
    const draft = { ...saved, cash_body_en: "" };
    const problems = saveProblems(saveBody(draft, stored));
    expect(
      lineMessage("cash_body_en", draft, saved, problems, null, []),
    ).toMatch(/^Write the English too/);
  });

  it("a line longer than the server takes is refused here, each Thai mark counted as the server counts it", () => {
    const saved = draftFromCopy({});
    const longEnglish = { ...saved, cash_tag_en: "a".repeat(121) };
    expect(saveProblems(saveBody(longEnglish, {})).cash_tag_en).toBe(
      "Too long for the card: 121 characters, and this line takes at most 120. Each Thai vowel and tone mark counts as one.",
    );
    expect(
      saveProblems(saveBody({ ...saved, cash_tag_en: "a".repeat(120) }, {})),
    ).toEqual({});
    // 40 characters to a reader, 120 as the server counts them: within the cap.
    const thai = "ที่ชี้".repeat(20);
    expect(thai).toHaveLength(120);
    expect(saveProblems(saveBody({ ...saved, cash_tag_th: thai }, {}))).toEqual(
      {},
    );
    expect(
      saveProblems(saveBody({ ...saved, cash_tag_th: `${thai}ก` }, {}))
        .cash_tag_th,
    ).toMatch(/^Too long for the card: 121 characters/);
    // An emoji is one, as the server counts it.
    expect(
      saveProblems(
        saveBody({ ...saved, cash_tag_en: `${"a".repeat(119)}🎉` }, {}),
      ),
    ).toEqual({});
    // So is a symbol with its emoji presentation mark (U+263A U+FE0F).
    const smile = String.fromCodePoint(0x263a, 0xfe0f);
    expect(smile).toHaveLength(2);
    expect(
      saveProblems(
        saveBody({ ...saved, cash_tag_en: `${"a".repeat(119)}${smile}` }, {}),
      ),
    ).toEqual({});
  });

  it("a rule the kit does not know shows on its line", () => {
    const saved = draftFromCopy({});
    const draft = { ...saved, cash_lead_en: "of what your friend spends" };
    const problems = saveProblems(saveBody(draft, {}));
    expect(
      lineMessage("cash_lead_en", draft, saved, problems, null, []),
    ).toMatch(/spends or pays/);
  });

  it("the server's reason shows while the box still holds what it judged", () => {
    const stored = { cash_tag_en: "Always", cash_tag_th: "" };
    const saved = draftFromCopy(stored);
    const readErrors = [{ field: "cash_tag_en", reason: "Server says no." }];
    expect(lineMessage("cash_tag_en", saved, saved, {}, null, readErrors)).toBe(
      "Server says no.",
    );
    const edited = { ...saved, cash_tag_en: "Always on" };
    expect(
      lineMessage("cash_tag_en", edited, saved, {}, null, readErrors),
    ).toBeNull();
  });

  it("a refused save's reason shows until that box changes", () => {
    const saved = draftFromCopy({});
    const draft = { ...saved, cash_lead_en: "of your friend's cashback" };
    const refusal = {
      draft,
      errors: [{ field: "cash_lead_en", reason: "Too long for the card." }],
    };
    expect(lineMessage("cash_lead_en", draft, saved, {}, refusal, [])).toBe(
      "Too long for the card.",
    );
    const edited = { ...draft, cash_lead_en: "of their cashback" };
    expect(
      lineMessage("cash_lead_en", edited, saved, {}, refusal, []),
    ).toBeNull();
  });
});

describe("lineErrorsFrom", () => {
  it("reads the server's per-line reasons off a refused save", () => {
    expect(
      lineErrorsFrom({
        message: "The referral card wording was not saved.",
        errors: [{ field: "cash_body_th", reason: "Keep {percent}." }],
      }),
    ).toEqual([{ field: "cash_body_th", reason: "Keep {percent}." }]);
    expect(lineErrorsFrom(new Error("offline"))).toEqual([]);
    expect(lineErrorsFrom({ errors: { cash_tag_en: ["x"] } })).toEqual([]);
  });
});

describe("cardPreview", () => {
  it("fills {percent} and {limit} in the chosen language", () => {
    const draft = draftFromCopy({});
    const en = cardPreview(draft, "en", { percent: 15, limit: 10 });
    expect(en.value).toBe("15%");
    expect(en.body).toContain("you get 15% of what they earned");
    expect(en.fine).toBe("Counts on their first 10 approved purchases.");
    const th = cardPreview(draft, "th", { percent: 15, limit: 10 });
    expect(th.fine).toBe("นับเฉพาะ 10 คำสั่งซื้อแรกที่อนุมัติแล้วของเพื่อน");
  });

  it("an emptied box previews the app's own sentence", () => {
    const draft = { ...draftFromCopy({}), cash_tag_en: "  " };
    expect(cardPreview(draft, "en", { percent: 15, limit: 10 }).tag).toBe(
      REFERRAL_SHIPPED_COPY.cash_tag_en,
    );
  });

  it("a number the server did not send stays a locked word, never a guess", () => {
    const preview = cardPreview(draftFromCopy({}), "en", {
      percent: null,
      limit: null,
    });
    expect(preview.value).toBe("—");
    expect(preview.fine).toContain("{limit}");
  });
});

describe("previewWords", () => {
  const read = (
    copy: Record<string, string>,
    errors: { field: string; reason: string }[],
  ) =>
    parseReferralOffer({
      referral_bonus_percent: 15,
      copy,
      errors,
      reward: {},
    });

  it("shows the app's own words for a stored line the app does not serve, and names it", () => {
    const halfPair = read({ cash_tag_en: "Every time" }, [
      { field: "cash_tag_th", reason: "Thai is missing." },
    ]);
    const saved = draftFromCopy(halfPair.copy);
    const words = previewWords(saved, saved, halfPair);
    expect(words.draft.cash_tag_en).toBe(REFERRAL_SHIPPED_COPY.cash_tag_en);
    expect(words.draft.cash_tag_th).toBe(REFERRAL_SHIPPED_COPY.cash_tag_th);
    expect(words.note).toBe(
      "Members read the app's own words for When it applies, so the card shows those. The stored words are not served until that line is fixed.",
    );

    const refused = read(
      { cash_lead_en: "of what they spend", cash_lead_th: "ของยอดใช้จ่าย" },
      [{ field: "cash_lead_en", reason: "Spend wording." }],
    );
    const refusedSaved = draftFromCopy(refused.copy);
    expect(
      previewWords(refusedSaved, refusedSaved, refused).draft.cash_lead_en,
    ).toBe(REFERRAL_SHIPPED_COPY.cash_lead_en);
  });

  it("names every such line, and shows a changed one as typed", () => {
    const both = read(
      { cash_tag_en: "Every time", cash_fine_th: "นับ {limit} คำสั่งซื้อแรก" },
      [
        { field: "cash_tag_th", reason: "Thai is missing." },
        { field: "cash_fine_en", reason: "English is missing." },
      ],
    );
    const saved = draftFromCopy(both.copy);
    expect(previewWords(saved, saved, both).note).toBe(
      "Members read the app's own words for When it applies and The condition, so the card shows those. The stored words are not served until those lines are fixed.",
    );
    const fixed = { ...saved, cash_tag_th: "ทุกครั้ง" };
    const words = previewWords(fixed, saved, both);
    expect(words.draft.cash_tag_en).toBe("Every time");
    expect(words.draft.cash_tag_th).toBe("ทุกครั้ง");
    expect(words.note).toMatch(/for The condition, so/);
  });

  it("leaves a served line and an untouched app line as they are, with no note", () => {
    const served = read(
      { cash_tag_en: "Every time", cash_tag_th: "ทุกครั้ง" },
      [],
    );
    const saved = draftFromCopy(served.copy);
    const words = previewWords(saved, saved, served);
    expect(words.draft).toEqual(saved);
    expect(words.note).toBeNull();
  });
});

describe("cardNotice", () => {
  const notice = (percent: unknown, bonus: unknown) =>
    cardNotice(
      parseReferralOffer({
        referral_bonus_percent: percent,
        reward: { referral_bonus_enabled: bonus },
      }),
    );

  it("says nothing while members see the card: the switch on and the share payable", () => {
    expect(notice(15, true)).toBeNull();
    expect(notice(100, true)).toBeNull();
    expect(notice(0.5, true)).toBeNull();
  });

  it("says members do not see the card while the switch is off or not known", () => {
    expect(notice(15, false)).toBe(
      "Members do not see this card while the Referral bonus is off. It shows here as they will read it once the bonus is on.",
    );
    expect(notice(15, undefined)).toBe(
      "The read does not say whether the Referral bonus is on. Members see this card only while it is on.",
    );
  });

  it("says members do not see the card while the share is not payable", () => {
    expect(notice(0, true)).toBe(
      "Members do not see this card while the inviter's share is 0%. It shows only above 0% and up to 100%.",
    );
    expect(notice(101, true)).toMatch(/inviter's share is 101%/);
    expect(notice(undefined, true)).toBe(
      "The read does not carry the inviter's share. Members see this card only while the share is above 0% and at most 100%.",
    );
  });
});

describe("readRefused", () => {
  it("is true for the server's 403 only: trying again cannot change it", () => {
    expect(readRefused({ status: 403, message: "No." })).toBe(true);
    expect(readRefused(Object.assign(new Error("No."), { status: 403 }))).toBe(
      true,
    );
    expect(readRefused({ status: 503 })).toBe(false);
    expect(readRefused(new Error("offline"))).toBe(false);
    expect(readRefused(null)).toBe(false);
  });
});

describe("otherPageFacts", () => {
  it("shows the rate, the first purchases, the window and the bonus switch", () => {
    expect(otherPageFacts(parseReferralOffer(SERVER_READ))).toEqual([
      { label: "Inviter's share", value: "15% of a friend's cashback" },
      { label: "Paid on a friend's first", value: "10 approved purchases" },
      { label: "Purchase window", value: "90 days from signing up" },
      { label: "Referral bonus", value: "On for new sign-ups" },
    ]);
  });

  it("says Not available yet for a fact the answer does not carry", () => {
    const facts = otherPageFacts(
      parseReferralOffer({
        referral_bonus_percent: 15,
        reward: { inviter_max_conversions: 1, referral_bonus_enabled: false },
      }),
    );
    expect(facts[1].value).toBe("1 approved purchase");
    expect(facts[2]).toEqual({
      label: "Purchase window",
      value: "Not available yet",
      muted: true,
    });
    expect(facts[3].value).toBe("Off for new sign-ups");
  });
});
