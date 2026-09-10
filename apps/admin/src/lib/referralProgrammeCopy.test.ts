import { describe, expect, it } from "vitest";

import {
  REFERRAL_COPY_ROWS,
  checkReferralCopyDraft,
  previewReferralCard,
} from "@/lib/referralProgrammeCopy";

/**
 * The same rules the API enforces, run in the browser so an operator sees the
 * problem while they are typing rather than after they press Save.
 *
 * A copy, deliberately, and the API stays the authority: this cannot be the
 * only check, because anything that reaches the endpoint another way would
 * bypass it. What it buys is that nobody learns the rules one rejection at a
 * time.
 */

const draft = (over: Record<string, string> = {}) => ({
  cash_tag_en: "Always earning",
  cash_tag_th: "ได้ตลอด",
  cash_lead_en: "of your friend's cashback, every time they shop",
  cash_lead_th: "ของเงินคืนที่เพื่อนได้รับ ทุกครั้งที่เพื่อนช้อป",
  cash_body_en: "You get {percent}% of what they earned.",
  cash_body_th: "คุณจะได้ {percent}% ของยอดที่เพื่อนได้รับ",
  cash_fine_en: "Counts on their first {limit} approved purchases.",
  cash_fine_th: "นับเฉพาะ {limit} คำสั่งซื้อแรกที่อนุมัติแล้วของเพื่อน",
  ...over,
});

describe("checkReferralCopyDraft > the wording that ships", () => {
  it("passes", () => {
    expect(checkReferralCopyDraft(draft())).toEqual({});
  });

  it("passes an untouched, empty page", () => {
    expect(checkReferralCopyDraft({})).toEqual({});
  });
});

describe("checkReferralCopyDraft > the framings the owner removed", () => {
  it.each([
    "of what your friend spends",
    "of your spending",
    "of the amount they pay",
    "of what the shop pays them",
    "of the merchant payout",
  ])("catches %j before the operator presses Save", (text) => {
    const problems = checkReferralCopyDraft(draft({ cash_lead_en: text }));
    expect(problems.cash_lead_en).toBeTruthy();
  });

  it("catches the Thai forms as well as the English", () => {
    // An operator editing only the Thai box can undo the rule just as
    // completely, and nobody reading the English column would ever see it.
    const problems = checkReferralCopyDraft(
      draft({ cash_lead_th: "ของยอดที่เพื่อนจ่าย" }),
    );
    expect(problems.cash_lead_th).toBeTruthy();
  });
});

describe("checkReferralCopyDraft > the numbers stay slots", () => {
  it("catches a percentage typed in place of its slot", () => {
    const problems = checkReferralCopyDraft(
      draft({ cash_body_en: "You get 15% of what they earned." }),
    );
    expect(problems.cash_body_en).toContain("{percent}");
  });

  it("catches fine print that lost its limit", () => {
    const problems = checkReferralCopyDraft(
      draft({ cash_fine_en: "Counts on their first ten purchases." }),
    );
    expect(problems.cash_fine_en).toContain("{limit}");
  });
});

describe("checkReferralCopyDraft > a language cannot be left behind", () => {
  it("asks for the Thai when only the English was written", () => {
    const problems = checkReferralCopyDraft({
      cash_lead_en: "of the cashback they receive",
    });
    expect(problems.cash_lead_th).toMatch(/Thai/i);
  });

  it("asks for the English when only the Thai was written", () => {
    const problems = checkReferralCopyDraft({ cash_lead_th: "ของเงินคืน" });
    expect(problems.cash_lead_en).toMatch(/English/i);
  });
});

describe("previewReferralCard > what the member will read", () => {
  it("fills the numbers the engine will fill", () => {
    const card = previewReferralCard(draft(), "en", { percent: 15, limit: 10 });
    expect(card.body).toBe("You get 15% of what they earned.");
    expect(card.fine).toBe("Counts on their first 10 approved purchases.");
    expect(card.value).toBe("15%");
  });

  it("previews the Thai a Thai member will read", () => {
    const card = previewReferralCard(draft(), "th", { percent: 15, limit: 10 });
    expect(card.lead).toBe("ของเงินคืนที่เพื่อนได้รับ ทุกครั้งที่เพื่อนช้อป");
    expect(card.body).toContain("15%");
  });

  it("shows the shipped sentence for a box the operator left empty", () => {
    // Otherwise the preview reads as if clearing a field deletes the line,
    // and an operator empties a box to remove copy that will still be there.
    const card = previewReferralCard({ cash_lead_en: "" }, "en", {
      percent: 15,
      limit: 10,
    });
    expect(card.lead).toBe("of your friend's cashback, every time they shop");
    expect(card.leadIsShipped).toBe(true);
  });

  it("marks a line the operator has taken over", () => {
    const card = previewReferralCard(
      draft({ cash_lead_en: "of their cashback" }),
      "en",
      {
        percent: 15,
        limit: 10,
      },
    );
    expect(card.leadIsShipped).toBe(false);
  });

  it("follows the live percentage, not one typed into the preview", () => {
    const card = previewReferralCard(draft(), "en", { percent: 12, limit: 10 });
    expect(card.value).toBe("12%");
    expect(card.body).toContain("12%");
  });
});

describe("the form's own shape", () => {
  it("describes all four lines in both languages and nothing else", () => {
    expect(REFERRAL_COPY_ROWS).toHaveLength(4);
    const fields = REFERRAL_COPY_ROWS.flatMap((r) => [r.en, r.th]);
    expect(fields).toEqual([
      "cash_tag_en",
      "cash_tag_th",
      "cash_lead_en",
      "cash_lead_th",
      "cash_body_en",
      "cash_body_th",
      "cash_fine_en",
      "cash_fine_th",
    ]);
  });

  it("tells the operator which slot each line must keep", () => {
    const body = REFERRAL_COPY_ROWS.find((r) => r.en === "cash_body_en");
    expect(body?.slot).toBe("percent");
    const tag = REFERRAL_COPY_ROWS.find((r) => r.en === "cash_tag_en");
    expect(tag?.slot).toBeNull();
  });
});
