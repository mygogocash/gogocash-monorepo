/**
 * The referral card's wording rules, run in the browser.
 *
 * A deliberate copy of what the API enforces, and the API stays the authority —
 * anything reaching that endpoint another way is still refused there. What this
 * buys is that an operator sees the problem while typing instead of learning
 * the rules one rejection at a time.
 *
 * The rules exist because two mistakes here are invisible on reading the
 * sentence back:
 *
 *  - describing the bonus as a share of what a friend SPENT, or of what the
 *    SHOP pays. Against spend the bonus is `percent x the brand's own rate`, a
 *    different number at every store, so no single printed figure is honest;
 *    against the shop's payout it quotes a figure no member ever sees.
 *  - typing a number where a slot belongs. `{percent}` and `{limit}` are filled
 *    from what the engine will actually pay; typed by hand they stop tracking
 *    it, and the card goes on promising the old rule.
 */

export type ReferralCopyField =
  | "cash_tag_en"
  | "cash_tag_th"
  | "cash_lead_en"
  | "cash_lead_th"
  | "cash_body_en"
  | "cash_body_th"
  | "cash_fine_en"
  | "cash_fine_th";

export type ReferralCopyDraft = Partial<Record<ReferralCopyField, string>>;

export interface ReferralCopyRow {
  /** What this line is, in the operator's words. */
  label: string;
  /** Why it exists, shown under the label. */
  hint: string;
  en: ReferralCopyField;
  th: ReferralCopyField;
  /** The placeholder this line must keep, or null when it takes no number. */
  slot: "percent" | "limit" | null;
  /** Roughly how much room the sentence needs. */
  lines: number;
}

/** The four lines of the cash reward, in the order they appear on the card. */
export const REFERRAL_COPY_ROWS: readonly ReferralCopyRow[] = [
  {
    label: "When it applies",
    hint: "The small grey line under the number. Says when the reward is available at all.",
    en: "cash_tag_en",
    th: "cash_tag_th",
    slot: null,
    lines: 1,
  },
  {
    label: "The key sentence",
    hint: "Sits beside the big number. This is the promise most members will ever read.",
    en: "cash_lead_en",
    th: "cash_lead_th",
    slot: null,
    lines: 2,
  },
  {
    label: "The full explanation",
    hint: "Opens when a member taps View more.",
    en: "cash_body_en",
    th: "cash_body_th",
    slot: "percent",
    lines: 4,
  },
  {
    label: "The condition",
    hint: "The last, smallest line. States the limit the payout engine enforces.",
    en: "cash_fine_en",
    th: "cash_fine_th",
    slot: "limit",
    lines: 2,
  },
];

/**
 * What the card says today, straight from the app.
 *
 * Shown as the placeholder in every empty box and used by the preview, so an
 * operator can see that clearing a field restores this rather than deleting the
 * line. Kept in step with `referralRewardCards.ts` by hand: the admin app does
 * not build against the mobile package.
 */
export const REFERRAL_SHIPPED_COPY: Record<ReferralCopyField, string> = {
  cash_tag_en: "Always earning",
  cash_tag_th: "ได้ตลอด",
  cash_lead_en: "of your friend's cashback, every time they shop",
  cash_lead_th: "ของเงินคืนที่เพื่อนได้รับ ทุกครั้งที่เพื่อนช้อป",
  cash_body_en:
    "When a friend you invited earns cashback, you get {percent}% of what they earned — as money in your wallet. Their own cashback is untouched; your share comes out of GoGoCash's fee.",
  cash_body_th:
    "เมื่อเพื่อนที่คุณชวนได้รับเงินคืน คุณจะได้ {percent}% ของยอดที่เพื่อนได้รับ เป็นเงินเข้ากระเป๋าของคุณ เงินคืนของเพื่อนไม่ลดลง ส่วนของคุณมาจากค่าธรรมเนียมของ GoGoCash",
  cash_fine_en: "Counts on their first {limit} approved purchases.",
  cash_fine_th: "นับเฉพาะ {limit} คำสั่งซื้อแรกที่อนุมัติแล้วของเพื่อน",
};

const SPEND_PATTERNS: readonly RegExp[] = [
  /\bspend(s|ing)?\b/i,
  /\bspent\b/i,
  /\b(they|you|their|your)\s+pay\b/i,
  /\bamount\s+(they|you)\s+pa(y|id)\b/i,
  /\border\s+total\b/i,
  /\bbasket\s+(total|value)\b/i,
  /ยอดที่[^\s]{0,12}จ่าย/,
  /ยอดใช้จ่าย/,
];

const SOURCE_PATTERNS: readonly RegExp[] = [
  /\b(shop|store|brand|merchant|retailer)s?\s+(pays|paid|pay)\b/i,
  /\b(shop|store|brand|merchant|retailer)\s+payout\b/i,
  /\bmerchant\s+payout\b/i,
  /\braw\s+payout\b/i,
  /ร้านค้า[^\s]{0,6}จ่าย/,
  /ยอดที่ร้าน/,
];

const SPEND_MESSAGE =
  "This describes the bonus as a share of what your friend spends or pays. Measured that way it is a different number at every store, so no single figure printed here is honest. Describe it as a share of their cashback.";

const SOURCE_MESSAGE =
  "This describes the bonus as a share of what the shop pays us — a figure no member can see, so it cannot be quoted to them. Describe it as a share of your friend's cashback.";

function filled(value: string | undefined): string {
  return typeof value === "string" ? value.trim() : "";
}

function slotsIn(text: string): string[] {
  return Array.from(text.matchAll(/\{(\w*)\}/g)).map((m) => m[1]);
}

function firstProblem(row: ReferralCopyRow, text: string): string | null {
  if (row.slot && !slotsIn(text).includes(row.slot)) {
    return `Keep {${row.slot}} in this sentence — the number is filled in from what the engine will actually pay, so it is never typed by hand.`;
  }
  const unknown = slotsIn(text).find((s) => s !== row.slot);
  if (unknown !== undefined) {
    return `Nothing fills {${unknown}}. ${
      row.slot
        ? `This line can only use {${row.slot}}.`
        : "This line takes no numbers."
    }`;
  }
  if (/\d/.test(text.replace(/\{\w*\}/g, " "))) {
    return "Numbers cannot be typed here. A figure written by hand stops following the engine, and the card would keep promising it after the rule changed.";
  }
  if (SPEND_PATTERNS.some((p) => p.test(text))) return SPEND_MESSAGE;
  if (SOURCE_PATTERNS.some((p) => p.test(text))) return SOURCE_MESSAGE;
  return null;
}

/** Field -> what is wrong with it. An empty object means the draft is saveable. */
export function checkReferralCopyDraft(
  draft: ReferralCopyDraft,
): Partial<Record<ReferralCopyField, string>> {
  const problems: Partial<Record<ReferralCopyField, string>> = {};

  for (const row of REFERRAL_COPY_ROWS) {
    const en = filled(draft[row.en]);
    const th = filled(draft[row.th]);

    if (en) {
      const problem = firstProblem(row, en);
      if (problem) problems[row.en] = problem;
    }
    if (th) {
      const problem = firstProblem(row, th);
      if (problem) problems[row.th] = problem;
    }

    /*
     * Half a pair is the quiet failure: English readers would get the new
     * promise and Thai readers the app's old one, with nothing on either screen
     * to say the two disagree.
     */
    if (en && !th) {
      problems[row.th] =
        "Write the Thai too. Editing the English leaves its old Thai unreachable, so Thai members would read English here.";
    }
    if (th && !en) {
      problems[row.en] =
        "Write the English too. It is what every other language falls back to, so it cannot be blank while Thai is set.";
    }
  }

  return problems;
}

export interface ReferralCardPreview {
  value: string;
  tag: string;
  lead: string;
  body: string;
  fine: string;
  tagIsShipped: boolean;
  leadIsShipped: boolean;
  bodyIsShipped: boolean;
  fineIsShipped: boolean;
}

function fill(text: string, values: Record<string, number>): string {
  return text.replace(/\{(\w+)\}/g, (token, key: string) =>
    values[key] === undefined ? token : String(values[key]),
  );
}

/**
 * The card as a member will read it, in one language.
 *
 * An empty box previews the sentence that ships in the app, not a blank line —
 * clearing a field restores the built-in copy rather than deleting the line,
 * and an operator who could not see that would empty a box expecting the text
 * to disappear.
 */
export function previewReferralCard(
  draft: ReferralCopyDraft,
  locale: "en" | "th",
  numbers: { percent: number; limit: number },
): ReferralCardPreview {
  const pick = (row: ReferralCopyRow) => {
    const field = locale === "th" ? row.th : row.en;
    const own = filled(draft[field]);
    return {
      text: fill(own || REFERRAL_SHIPPED_COPY[field], numbers),
      shipped: !own,
    };
  };

  const [tag, lead, body, fine] = REFERRAL_COPY_ROWS.map(pick);

  return {
    value: `${numbers.percent}%`,
    tag: tag.text,
    lead: lead.text,
    body: body.text,
    fine: fine.text,
    tagIsShipped: tag.shipped,
    leadIsShipped: lead.shipped,
    bodyIsShipped: body.shipped,
    fineIsShipped: fine.shipped,
  };
}
