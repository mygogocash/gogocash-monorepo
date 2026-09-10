/**
 * The referral card's words, as an operator may edit them.
 *
 * MONEY-ADJACENT. Nothing here moves a satang, but every string it accepts is
 * quoted to members as the terms of a payout, so a bad save is a promise
 * GoGoCash then has to honour or break. The validator below is the whole point
 * of the module: it is what a free text box does not give you.
 *
 * Two failures are guarded, and neither is visible on reading the sentence
 * back — which is exactly why prose review does not catch them:
 *
 *  1. RE-FRAMING THE BASE. The bonus is a share of the friend's cashback.
 *     Against what the friend SPENT it is `percent x the brand's own rate`, a
 *     different number at every store, so no single published figure is honest;
 *     on a low-rate brand it promises more than the brand ever paid us. Against
 *     what the SHOP pays it quotes a figure no member can see. The owner
 *     removed both framings on 2026-09-10, and an editable field hands them
 *     straight back.
 *
 *  2. A NUMBER TYPED BY HAND. `{percent}` and `{limit}` are filled from what
 *     the engine will actually pay. Typed as literals they stop tracking it,
 *     and the card starts quoting a rule nobody enforces — while continuing to
 *     read perfectly.
 */

export const REFERRAL_COPY_FIELDS = [
  'cash_tag_en',
  'cash_tag_th',
  'cash_lead_en',
  'cash_lead_th',
  'cash_body_en',
  'cash_body_th',
  'cash_fine_en',
  'cash_fine_th',
] as const;

export type ReferralCopyField = (typeof REFERRAL_COPY_FIELDS)[number];

export type ReferralProgrammeCopy = Partial<Record<ReferralCopyField, string>>;

export interface ReferralCopyError {
  field: string;
  reason: string;
}

/** Which placeholders the engine fills for each field, and whether one is required. */
const SLOTS: Record<
  ReferralCopyField,
  { allowed: string[]; required?: string }
> = {
  cash_tag_en: { allowed: [] },
  cash_tag_th: { allowed: [] },
  cash_lead_en: { allowed: [] },
  cash_lead_th: { allowed: [] },
  cash_body_en: { allowed: ['percent'], required: 'percent' },
  cash_body_th: { allowed: ['percent'], required: 'percent' },
  cash_fine_en: { allowed: ['limit'], required: 'limit' },
  cash_fine_th: { allowed: ['limit'], required: 'limit' },
};

/** en/th pairs — one written without the other leaves a language behind. */
const PAIRS: ReadonlyArray<readonly [ReferralCopyField, ReferralCopyField]> = [
  ['cash_tag_en', 'cash_tag_th'],
  ['cash_lead_en', 'cash_lead_th'],
  ['cash_body_en', 'cash_body_th'],
  ['cash_fine_en', 'cash_fine_th'],
];

const SPEND_REASON =
  'The bonus cannot be described as a share of what a friend spends or pays. ' +
  'Measured against spend it is a different number at every store, so any ' +
  'figure printed here over-promises somewhere. Describe it as a share of the ' +
  "friend's cashback.";

const SOURCE_REASON =
  'The bonus cannot be described as a share of what the shop, brand or ' +
  'merchant pays. Members never see that figure, so it cannot be quoted to ' +
  "them. Describe it as a share of the friend's cashback.";

/*
 * Thai is checked as well as English, and not as a courtesy. An operator who
 * edits only the Thai field undoes the rule just as completely, and nobody
 * reviewing the English column would ever see it.
 *
 * The Thai patterns are deliberately narrow — "ยอดที่…จ่าย" (the amount that
 * someone pays), "ยอดใช้จ่าย" (spending) — rather than banning จ่าย outright,
 * which would also reject honest sentences about GoGoCash's own fee.
 */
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

function isFilled(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/** Every `{token}` the operator left in the string, in order. */
function slotsIn(text: string): string[] {
  return Array.from(text.matchAll(/\{(\w*)\}/g)).map((m) => m[1]);
}

function withoutSlots(text: string): string {
  return text.replace(/\{\w*\}/g, ' ');
}

/**
 * The first thing wrong with one field, or null.
 *
 * First, not all: an operator fixes one problem at a time, and four complaints
 * about the same sentence read as four different sentences being wrong.
 */
function checkField(
  field: ReferralCopyField,
  raw: string,
): ReferralCopyError | null {
  const text = raw.trim();
  const rule = SLOTS[field];

  // Slots before digits: a sentence with its number typed out has usually lost
  // the slot too, and "put {percent} back" is the useful half of that answer.
  if (rule.required && !slotsIn(text).includes(rule.required)) {
    return {
      field,
      reason: `This sentence must keep its {${rule.required}} slot — the number is filled in from what the engine will actually pay, so it can never be typed by hand.`,
    };
  }

  const unknown = slotsIn(text).find((slot) => !rule.allowed.includes(slot));
  if (unknown !== undefined) {
    return {
      field,
      reason: `Nothing fills {${unknown}} here. This sentence can only use ${
        rule.allowed.length
          ? rule.allowed.map((s) => `{${s}}`).join(', ')
          : 'plain words'
      }.`,
    };
  }

  if (/\d/.test(withoutSlots(text))) {
    return {
      field,
      reason:
        'Numbers cannot be typed into this sentence. A figure written by hand stops following the engine, and the card would go on promising it after the real rule changed.',
    };
  }

  if (SPEND_PATTERNS.some((p) => p.test(text))) {
    return { field, reason: SPEND_REASON };
  }

  if (SOURCE_PATTERNS.some((p) => p.test(text))) {
    return { field, reason: SOURCE_REASON };
  }

  return null;
}

/**
 * Everything wrong with a draft, or an empty array.
 *
 * An empty draft is valid and means "leave the built-in copy alone" — this is
 * an override layer, not a replacement, so a fresh install and a cleared field
 * both fall back to the strings that ship with the app.
 */
export function validateReferralProgrammeCopy(
  input: ReferralProgrammeCopy,
): ReferralCopyError[] {
  const errors: ReferralCopyError[] = [];
  const known = new Set<string>(REFERRAL_COPY_FIELDS);

  for (const key of Object.keys(input ?? {})) {
    if (!known.has(key)) {
      errors.push({
        field: key,
        reason: `${key} is not part of the referral card.`,
      });
    }
  }

  for (const field of REFERRAL_COPY_FIELDS) {
    const value = input?.[field];
    if (!isFilled(value)) continue;
    const problem = checkField(field, value);
    if (problem) errors.push(problem);
  }

  /*
   * A pair half-written is the quiet one. Thai is resolved from the English
   * text, so an edited English sentence has no Thai to find: leave the Thai
   * blank and every Thai reader gets English, with nothing on screen to say so.
   */
  for (const [en, th] of PAIRS) {
    const hasEn = isFilled(input?.[en]);
    const hasTh = isFilled(input?.[th]);
    if (hasEn && !hasTh) {
      errors.push({
        field: th,
        reason:
          'Thai is missing. Editing the English sentence leaves its old Thai unreachable, so this has to be written too — otherwise every Thai reader sees English here.',
      });
    }
    if (hasTh && !hasEn) {
      errors.push({
        field: en,
        reason:
          'English is missing. It is the sentence every other language falls back to, so it cannot be left blank while Thai is set.',
      });
    }
  }

  return errors;
}

/** One line of the card, named as the app names it rather than as the DB does. */
export type ReferralCopySlot = 'tag' | 'lead' | 'body' | 'fine';

export type ReferralOverrideSet = Partial<Record<ReferralCopySlot, string>>;

export interface ReferralProgrammeOverrides {
  en: ReferralOverrideSet;
  th: ReferralOverrideSet;
}

const SLOT_OF: Record<ReferralCopyField, ReferralCopySlot> = {
  cash_tag_en: 'tag',
  cash_tag_th: 'tag',
  cash_lead_en: 'lead',
  cash_lead_th: 'lead',
  cash_body_en: 'body',
  cash_body_th: 'body',
  cash_fine_en: 'fine',
  cash_fine_th: 'fine',
};

/**
 * The operator's sentences, cleaned, re-checked, and grouped by language.
 *
 * Three things it will not do, each of which would put two different offers in
 * front of members at once:
 *
 *  - serve half a pair. English without Thai (or the reverse) leaves one
 *    audience on the app's built-in copy and the other on the operator's.
 *  - serve a sentence that would fail validation today. Rules tighten; a row
 *    written under an older one must not keep running because it is already
 *    saved.
 *  - serve a line whose partner in the same pair failed. Dropping only the bad
 *    half arrives at the same split from the other direction.
 *
 * Absent means "the app's own copy stands", which is why an untouched record
 * and a record full of rejected text both return nothing.
 */
export function resolveReferralProgrammeOverrides(
  stored: ReferralProgrammeCopy | null | undefined,
): ReferralProgrammeOverrides {
  const out: ReferralProgrammeOverrides = { en: {}, th: {} };
  if (!stored) return out;

  for (const [en, th] of PAIRS) {
    const enText = isFilled(stored[en]) ? stored[en].trim() : '';
    const thText = isFilled(stored[th]) ? stored[th].trim() : '';
    if (!enText || !thText) continue;
    if (checkField(en, enText) || checkField(th, thText)) continue;
    out.en[SLOT_OF[en]] = enText;
    out.th[SLOT_OF[th]] = thText;
  }

  return out;
}
