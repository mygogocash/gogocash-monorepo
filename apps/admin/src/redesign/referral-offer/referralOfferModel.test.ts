import { describe, expect, it } from "vitest";

import { REFERRAL_SHIPPED_COPY } from "@/lib/referralProgrammeCopy";

import {
  cardPreview,
  changedLines,
  draftFromCopy,
  lineErrorsFrom,
  lineMessage,
  otherPageFacts,
  parseReferralOffer,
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
    const draft = draftFromCopy({ cash_lead_en: "  custom lead  " });
    expect(draft.cash_lead_en).toBe("  custom lead  ");
    expect(draft.cash_lead_th).toBe(REFERRAL_SHIPPED_COPY.cash_lead_th);
    expect(draft.cash_body_en).toBe(REFERRAL_SHIPPED_COPY.cash_body_en);
    expect(Object.keys(draft)).toHaveLength(8);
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
    const body = saveBody(saved);
    expect(Object.keys(body).sort()).toEqual(
      Object.keys(REFERRAL_SHIPPED_COPY).sort(),
    );
    expect(Object.values(body).every((value) => value === "")).toBe(true);
  });

  it("a changed line sends both languages, the untouched one included", () => {
    const saved = draftFromCopy({});
    const draft = { ...saved, cash_lead_en: " of your friend's cashback " };
    const body = saveBody(draft);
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
    const body = saveBody(draft);
    expect(body.cash_tag_en).toBe("");
    expect(body.cash_tag_th).toBe("");
  });

  it("an untouched line sends what is stored, trimmed", () => {
    const stored = { cash_tag_en: " Every time ", cash_tag_th: "ทุกครั้ง" };
    const saved = draftFromCopy(stored);
    const draft = { ...saved, cash_fine_en: "Counts on {limit} buys." };
    const body = saveBody(draft);
    expect(body.cash_tag_en).toBe("Every time");
    expect(body.cash_tag_th).toBe("ทุกครั้ง");
    expect(body.cash_fine_th).toBe(REFERRAL_SHIPPED_COPY.cash_fine_th);
  });

  it("half a stored pair goes back whole, with the Thai the box shows", () => {
    const stored = { cash_tag_en: "Every time" };
    const body = saveBody(draftFromCopy(stored));
    expect(body.cash_tag_en).toBe("Every time");
    expect(body.cash_tag_th).toBe(REFERRAL_SHIPPED_COPY.cash_tag_th);
    expect(saveProblems(body)).toEqual({});
  });
});

describe("saveProblems and lineMessage", () => {
  it("a line that lost {percent} blocks the save", () => {
    const saved = draftFromCopy({});
    const draft = {
      ...saved,
      cash_body_en: "You get a share of what they earned.",
    };
    const problems = saveProblems(saveBody(draft));
    expect(Object.keys(problems)).toEqual(["cash_body_en"]);
  });

  it("the kit already says a locked word is missing, so the line adds nothing", () => {
    const saved = draftFromCopy({});
    const draft = {
      ...saved,
      cash_body_en: "You get a share of what they earned.",
    };
    const problems = saveProblems(saveBody(draft));
    expect(
      lineMessage("cash_body_en", draft, saved, problems, null, []),
    ).toBeNull();
  });

  it("a rule the kit does not know shows on its line", () => {
    const saved = draftFromCopy({});
    const draft = { ...saved, cash_lead_en: "of what your friend spends" };
    const problems = saveProblems(saveBody(draft));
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
