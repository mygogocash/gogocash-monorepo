import { describe, expect, it } from "vitest";

import { REFERRAL_SHIPPED_COPY } from "@/lib/referralProgrammeCopy";

import {
  cardNotice,
  cardPreview,
  changedLines,
  draftFromCopy,
  lineMessage,
  otherPageLines,
  parseReferralOffer,
  previewWords,
  readRefused,
  recordAfterSave,
  saveBody,
  saveProblems,
  unchangedHalves,
  wordingHelper,
  type ReferralDraft,
  type UnchangedHalf,
} from "./referralOfferModel";

/** lineMessage's context, with the numbers the read carried. */
function context(
  draft: ReferralDraft,
  saved: ReferralDraft,
  problems: ReturnType<typeof saveProblems>,
  readErrors: { field: string; reason: string }[] = [],
  halves: UnchangedHalf[] = [],
) {
  return {
    draft,
    saved,
    problems,
    readErrors,
    numbers: { percent: 15, limit: 10 },
    halves,
  };
}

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
  it("reads the rate, the purchase limit, the switch, the stored words and the server's line errors", () => {
    const read = parseReferralOffer(SERVER_READ);
    expect(read.percent).toBe(15);
    expect(read.firstPurchases).toBe(10);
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
    expect(parseReferralOffer({ reward: {} }).firstPurchases).toBeNull();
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

describe("saveBody and recordAfterSave", () => {
  it("an untouched draft sends nothing, and the record it would leave is all eight boxes, never a number", () => {
    const saved = draftFromCopy({});
    expect(saveBody(saved, {})).toEqual({});
    const record = recordAfterSave(saved, {});
    expect(Object.keys(record).sort()).toEqual(
      Object.keys(REFERRAL_SHIPPED_COPY).sort(),
    );
    expect(Object.values(record).every((value) => value === "")).toBe(true);
  });

  it("sends only the line the operator changed, both languages of it, so a save never writes back words another admin saved since", () => {
    // This visit read Every time / ทุกครั้ง on the first line. Another admin
    // may have changed it since: an untouched line is left out of the save,
    // and the server keeps what it holds.
    const stored = { cash_tag_en: "Every time", cash_tag_th: "ทุกครั้ง" };
    const saved = draftFromCopy(stored);
    const draft = { ...saved, cash_lead_en: " of your friend's cashback " };
    expect(saveBody(draft, stored)).toEqual({
      cash_lead_en: "of your friend's cashback",
      cash_lead_th: REFERRAL_SHIPPED_COPY.cash_lead_th,
    });
  });

  it("two changed lines send those two lines only", () => {
    const saved = draftFromCopy({});
    const draft = {
      ...saved,
      cash_tag_th: "ทุกครั้ง",
      cash_fine_en: "Counts on {limit} buys.",
    };
    expect(Object.keys(saveBody(draft, {})).sort()).toEqual([
      "cash_fine_en",
      "cash_fine_th",
      "cash_tag_en",
      "cash_tag_th",
    ]);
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
    expect(saveBody(draft, stored)).toEqual({
      cash_tag_en: "",
      cash_tag_th: "",
    });
  });

  it("the record an untouched line leaves is what is stored, trimmed, and the line is not sent", () => {
    const stored = { cash_tag_en: " Every time ", cash_tag_th: "ทุกครั้ง" };
    const saved = draftFromCopy(stored);
    const draft = { ...saved, cash_fine_en: "Counts on {limit} buys." };
    const record = recordAfterSave(draft, stored);
    expect(record.cash_tag_en).toBe("Every time");
    expect(record.cash_tag_th).toBe("ทุกครั้ง");
    expect(record.cash_fine_th).toBe(REFERRAL_SHIPPED_COPY.cash_fine_th);
    expect(saveBody(draft, stored)).not.toHaveProperty("cash_tag_en");
  });

  it("English left as the app's, Thai rewritten: both go, the Thai as typed", () => {
    const saved = draftFromCopy({});
    const draft = {
      ...saved,
      cash_lead_th: " ของเงินคืนเพื่อน ทุกครั้งที่ซื้อ ",
    };
    expect(saveBody(draft, {})).toEqual({
      cash_lead_en: REFERRAL_SHIPPED_COPY.cash_lead_en,
      cash_lead_th: "ของเงินคืนเพื่อน ทุกครั้งที่ซื้อ",
    });
  });

  it("half a stored pair is never completed behind the operator's back: it needs fixing before any save", () => {
    const stored = { cash_tag_en: "Every time" };
    const draft = {
      ...draftFromCopy(stored),
      cash_lead_en: "of what your friend earns back",
    };
    const record = recordAfterSave(draft, stored);
    expect(record.cash_tag_en).toBe("Every time");
    expect(record.cash_tag_th).toBe("");
    expect(Object.keys(saveProblems(record))).toEqual(["cash_tag_th"]);
    expect(saveBody(draft, stored)).not.toHaveProperty("cash_tag_th");
  });
});

describe("saveProblems and lineMessage", () => {
  it("a line that lost {percent} blocks the save", () => {
    const saved = draftFromCopy({});
    const draft = {
      ...saved,
      cash_body_en: "You get a share of what they earned.",
    };
    const problems = saveProblems(recordAfterSave(draft, {}));
    expect(Object.keys(problems)).toEqual(["cash_body_en"]);
  });

  it("a box that lost its locked word says so in the board's words (1C), with the number the engine pays today", () => {
    const saved = draftFromCopy({});
    const draft = {
      ...saved,
      cash_body_en: "You get a share of what they earned.",
      cash_fine_th: "นับคำสั่งซื้อแรก",
    };
    const problems = saveProblems(recordAfterSave(draft, {}));
    expect(lineMessage("cash_body_en", context(draft, saved, problems))).toBe(
      "This line needs {percent}. The English line lost {percent}. Put it back where the number belongs; it is filled in from what the engine pays (15% today).",
    );
    expect(lineMessage("cash_fine_th", context(draft, saved, problems))).toBe(
      "This line needs {limit}. The Thai line lost {limit}. Put it back where the number belongs; it is filled in from what the engine pays (the first 10 approved purchases today).",
    );
    // A number the read did not carry is never guessed.
    expect(
      lineMessage("cash_body_en", {
        ...context(draft, saved, problems),
        numbers: { percent: null, limit: null },
      }),
    ).toBe(
      "This line needs {percent}. The English line lost {percent}. Put it back where the number belongs; it is filled in from what the engine pays.",
    );
  });

  it("an emptied box on a line with a locked word still says to write it", () => {
    const stored = {
      cash_body_en: "You get {percent}% of their cashback.",
      cash_body_th: "คุณได้ {percent}% ของเงินคืนเพื่อน",
    };
    const saved = draftFromCopy(stored);
    const draft = { ...saved, cash_body_en: "" };
    const problems = saveProblems(recordAfterSave(draft, stored));
    expect(
      lineMessage("cash_body_en", context(draft, saved, problems)),
    ).toMatch(/^Write the English too/);
  });

  it("a line longer than the server takes is refused here, each Thai mark counted as the server counts it", () => {
    const saved = draftFromCopy({});
    const longEnglish = { ...saved, cash_tag_en: "a".repeat(121) };
    expect(saveProblems(recordAfterSave(longEnglish, {})).cash_tag_en).toBe(
      "Too long for the card: 121 characters, and this line takes at most 120. Each Thai vowel and tone mark counts as one.",
    );
    expect(
      saveProblems(
        recordAfterSave({ ...saved, cash_tag_en: "a".repeat(120) }, {}),
      ),
    ).toEqual({});
    // 40 characters to a reader, 120 as the server counts them: within the cap.
    const thai = "ที่ชี้".repeat(20);
    expect(thai).toHaveLength(120);
    expect(
      saveProblems(recordAfterSave({ ...saved, cash_tag_th: thai }, {})),
    ).toEqual({});
    expect(
      saveProblems(recordAfterSave({ ...saved, cash_tag_th: `${thai}ก` }, {}))
        .cash_tag_th,
    ).toMatch(/^Too long for the card: 121 characters/);
    // An emoji is one, as the server counts it.
    expect(
      saveProblems(
        recordAfterSave({ ...saved, cash_tag_en: `${"a".repeat(119)}🎉` }, {}),
      ),
    ).toEqual({});
    // So is a symbol with its emoji presentation mark (U+263A U+FE0F).
    const smile = String.fromCodePoint(0x263a, 0xfe0f);
    expect(smile).toHaveLength(2);
    expect(
      saveProblems(
        recordAfterSave(
          { ...saved, cash_tag_en: `${"a".repeat(119)}${smile}` },
          {},
        ),
      ),
    ).toEqual({});
  });

  it.each([
    ["cash_tag_en", 120],
    ["cash_tag_th", 120],
    ["cash_lead_en", 200],
    ["cash_lead_th", 200],
    ["cash_body_en", 600],
    ["cash_body_th", 600],
    ["cash_fine_en", 300],
    ["cash_fine_th", 300],
  ] as const)(
    "%s takes %i characters, as the server's @MaxLength does, and refuses one more",
    (field, max) => {
      const saved = draftFromCopy({});
      const slot = field.startsWith("cash_body")
        ? "{percent}"
        : field.startsWith("cash_fine")
          ? "{limit}"
          : "";
      const text = (extra: number) =>
        `${slot}${"a".repeat(max - slot.length + extra)}`;
      expect(
        saveProblems(recordAfterSave({ ...saved, [field]: text(0) }, {}))[
          field
        ],
      ).toBeUndefined();
      expect(
        saveProblems(recordAfterSave({ ...saved, [field]: text(1) }, {}))[
          field
        ],
      ).toBe(
        `Too long for the card: ${max + 1} characters, and this line takes at most ${max}. Each Thai vowel and tone mark counts as one.`,
      );
    },
  );

  it("a rule the kit does not know shows on its line", () => {
    const saved = draftFromCopy({});
    const draft = { ...saved, cash_lead_en: "of what your friend spends" };
    const problems = saveProblems(recordAfterSave(draft, {}));
    expect(
      lineMessage("cash_lead_en", context(draft, saved, problems)),
    ).toMatch(/spends or pays/);
  });

  it("the server's reason shows while the box still holds what it judged", () => {
    const stored = { cash_tag_en: "Always", cash_tag_th: "" };
    const saved = draftFromCopy(stored);
    const readErrors = [{ field: "cash_tag_en", reason: "Server says no." }];
    expect(
      lineMessage("cash_tag_en", context(saved, saved, {}, readErrors)),
    ).toBe("Server says no.");
    const edited = { ...saved, cash_tag_en: "Always on" };
    expect(
      lineMessage("cash_tag_en", context(edited, saved, {}, readErrors)),
    ).toBeNull();
  });

  it("the box left as it opened beside a changed one says what its readers will read, until the line is ticked (M1)", () => {
    const read = parseReferralOffer({ copy: {}, errors: [] });
    const saved = draftFromCopy({});
    const draft = { ...saved, cash_lead_en: "of what your friend earns back" };
    const halves = unchangedHalves(draft, read, {});
    expect(
      lineMessage("cash_lead_th", context(draft, saved, {}, [], halves)),
    ).toBe(
      "The Thai was not changed. Thai members will keep reading the app's sentence.",
    );
    // The changed box itself says nothing.
    expect(
      lineMessage("cash_lead_en", context(draft, saved, {}, [], halves)),
    ).toBeNull();
    const ticked = unchangedHalves(draft, read, {
      cash_lead_en: halves[0].words,
    });
    expect(
      lineMessage("cash_lead_th", context(draft, saved, {}, [], ticked)),
    ).toBeNull();
  });

  it("the server's reason on that box comes before the warning", () => {
    const stored = { cash_tag_en: "Always", cash_tag_th: "เสมอ" };
    const read = parseReferralOffer({
      copy: stored,
      errors: [{ field: "cash_tag_en", reason: "Server says no." }],
    });
    const saved = draftFromCopy(stored);
    const draft = { ...saved, cash_tag_th: "ทุกครั้ง" };
    const halves = unchangedHalves(draft, read, {});
    expect(halves.map((half) => half.field)).toEqual(["cash_tag_en"]);
    expect(
      lineMessage(
        "cash_tag_en",
        context(draft, saved, {}, read.errors, halves),
      ),
    ).toBe("Server says no.");
  });
});

describe("unchangedHalves (M1: one language changed, the other as it opened)", () => {
  const read = (
    copy: Record<string, string> = {},
    errors: { field: string; reason: string }[] = [],
  ) => parseReferralOffer({ copy, errors });

  it("an English-only change on a line with nothing stored names the Thai: Thai members keep the app's sentence", () => {
    const draft = {
      ...draftFromCopy({}),
      cash_lead_en: "of what your friend earns back",
    };
    expect(unchangedHalves(draft, read(), {})).toEqual([
      {
        line: "cash_lead_en",
        field: "cash_lead_th",
        warning:
          "The Thai was not changed. Thai members will keep reading the app's sentence.",
        tick: "The Thai still says the same",
        words: JSON.stringify([
          "of what your friend earns back",
          REFERRAL_SHIPPED_COPY.cash_lead_th,
        ]),
        ticked: false,
      },
    ]);
  });

  it("a Thai-only change names the English, the other direction", () => {
    const draft = {
      ...draftFromCopy({}),
      cash_tag_th: "ทุกครั้ง",
    };
    const [half] = unchangedHalves(draft, read(), {});
    expect(half.field).toBe("cash_tag_en");
    expect(half.warning).toBe(
      "The English was not changed. English members will keep reading the app's sentence.",
    );
    expect(half.tick).toBe("The English still says the same");
  });

  it("a stored pair: the other language keeps the stored sentence", () => {
    const stored = { cash_tag_en: "Every time", cash_tag_th: "ทุกครั้ง" };
    const draft = { ...draftFromCopy(stored), cash_tag_en: "Every day" };
    expect(unchangedHalves(draft, read(stored), {})[0].warning).toBe(
      "The Thai was not changed. Thai members will keep reading the stored sentence.",
    );
  });

  it("a stored line the app does not serve today: the other language starts reading the stored sentence", () => {
    // Half a pair: the missing Thai written, the stored English left alone.
    const half = { cash_tag_en: "Every time" };
    const completed = { ...draftFromCopy(half), cash_tag_th: "ทุกครั้ง" };
    expect(unchangedHalves(completed, read(half), {})[0].warning).toBe(
      "The English was not changed. English members will read the stored sentence instead of the app's.",
    );
    // A whole pair the server refuses: the refused English fixed, the Thai left alone.
    const refused = {
      cash_lead_en: "of what they spend",
      cash_lead_th: "ของเงินคืนเพื่อน",
    };
    const fixed = {
      ...draftFromCopy(refused),
      cash_lead_en: "of what your friend earns back",
    };
    expect(
      unchangedHalves(
        fixed,
        read(refused, [{ field: "cash_lead_en", reason: "Spend wording." }]),
        {},
      )[0].warning,
    ).toBe(
      "The Thai was not changed. Thai members will read the stored sentence instead of the app's.",
    );
  });

  it("says nothing on a line where both boxes changed, or neither", () => {
    const saved = draftFromCopy({});
    expect(unchangedHalves(saved, read(), {})).toEqual([]);
    const both = {
      ...saved,
      cash_lead_en: "of what your friend earns back",
      cash_lead_th: "ของเงินคืนเพื่อน ทุกครั้งที่ซื้อ",
    };
    expect(unchangedHalves(both, read(), {})).toEqual([]);
  });

  it("says nothing on a line with a problem in either box: the problem asks for an edit first", () => {
    const saved = draftFromCopy({});
    const spend = { ...saved, cash_lead_en: "of what your friend spends" };
    expect(unchangedHalves(spend, read(), {})).toEqual([]);
    // A paste that lost {percent} in the Thai: the English is not named.
    const lost = { ...saved, cash_body_th: "คุณได้ส่วนแบ่งของเงินคืนเพื่อน" };
    expect(unchangedHalves(lost, read(), {})).toEqual([]);
  });

  it("says nothing on a line the save would clear: an emptied box beside the app's sentence", () => {
    const draft = { ...draftFromCopy({}), cash_tag_en: "" };
    expect(recordAfterSave(draft, {}).cash_tag_th).toBe("");
    expect(unchangedHalves(draft, read(), {})).toEqual([]);
  });

  it("a tick holds only for the words it was given: any later edit to the line takes it away", () => {
    const draft = {
      ...draftFromCopy({}),
      cash_lead_en: "of what your friend earns back",
    };
    const [half] = unchangedHalves(draft, read(), {});
    const ticks = { cash_lead_en: half.words };
    expect(unchangedHalves(draft, read(), ticks)[0].ticked).toBe(true);
    const rewritten = { ...draft, cash_lead_en: "of their cashback" };
    expect(unchangedHalves(rewritten, read(), ticks)[0].ticked).toBe(false);
    // A tick for another line does not count here.
    expect(
      unchangedHalves(draft, read(), { cash_tag_en: half.words })[0].ticked,
    ).toBe(false);
  });
});

describe("wordingHelper", () => {
  it("says how to get the app's own sentence back while nothing needs fixing", () => {
    const record = recordAfterSave(draftFromCopy({}), {});
    expect(wordingHelper(saveProblems(record), record, [])).toBe(
      "Leave both boxes of a line empty to use the app's own sentence.",
    );
  });

  it("says Save stays off until every line has its number while a box lost one (1C)", () => {
    const draft = {
      ...draftFromCopy({}),
      cash_body_th: "คุณได้ส่วนแบ่งของเงินคืนเพื่อน",
    };
    const record = recordAfterSave(draft, {});
    expect(wordingHelper(saveProblems(record), record, [])).toBe(
      "Save stays off until every line has its number.",
    );
  });

  it("says every line must be fixed while any other rule is broken, a lost number included", () => {
    const draft = {
      ...draftFromCopy({}),
      cash_body_th: "คุณได้ส่วนแบ่งของเงินคืนเพื่อน",
      cash_lead_en: "of what your friend spends",
    };
    const record = recordAfterSave(draft, {});
    expect(wordingHelper(saveProblems(record), record, [])).toBe(
      "Save stays off until every line is fixed.",
    );
  });

  it("says Save stays off until every changed line is checked in English and Thai while a line waits for its tick (M1)", () => {
    const read = parseReferralOffer({ copy: {}, errors: [] });
    const draft = {
      ...draftFromCopy({}),
      cash_lead_en: "of what your friend earns back",
    };
    const record = recordAfterSave(draft, {});
    const halves = unchangedHalves(draft, read, {});
    expect(wordingHelper(saveProblems(record), record, halves)).toBe(
      "Save stays off until every changed line is checked in English and Thai.",
    );
    // Ticked, the line goes as it is.
    const ticked = unchangedHalves(draft, read, {
      cash_lead_en: halves[0].words,
    });
    expect(wordingHelper(saveProblems(record), record, ticked)).toBe(
      "Leave both boxes of a line empty to use the app's own sentence.",
    );
    // With a lost number on another line too, the line is not only a number.
    const both = {
      ...draft,
      cash_body_th: "คุณได้ส่วนแบ่งของเงินคืนเพื่อน",
    };
    const bothRecord = recordAfterSave(both, {});
    expect(
      wordingHelper(
        saveProblems(bothRecord),
        bothRecord,
        unchangedHalves(both, read, {}),
      ),
    ).toBe("Save stays off until every line is fixed.");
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
    // Any other refusal of the read may pass on a retry.
    expect(readRefused({ status: 400 })).toBe(false);
    expect(readRefused({ status: 404 })).toBe(false);
    expect(readRefused({ status: 429 })).toBe(false);
    expect(readRefused(new Error("offline"))).toBe(false);
    expect(readRefused(null)).toBe(false);
  });
});

describe("otherPageLines", () => {
  it("names where the share, the switch and the purchase limit are set, with today's numbers (1A)", () => {
    expect(otherPageLines(parseReferralOffer(SERVER_READ))).toEqual([
      "15% and the bonus switch: Referral program",
      "First 10 approved purchases: set in the payout engine",
    ]);
  });

  it("names the place without a number the answer does not carry, and says one purchase in the singular", () => {
    expect(
      otherPageLines(
        parseReferralOffer({ reward: { inviter_max_conversions: 1 } }),
      ),
    ).toEqual([
      "The inviter's share and the bonus switch: Referral program",
      "First approved purchase: set in the payout engine",
    ]);
    expect(otherPageLines(parseReferralOffer({}))[1]).toBe(
      "How many approved purchases count: set in the payout engine",
    );
  });
});
