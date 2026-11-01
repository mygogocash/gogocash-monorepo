import {
  REFERRAL_COPY_ROWS,
  REFERRAL_SHIPPED_COPY,
  checkReferralCopyDraft,
  type ReferralCopyDraft,
  type ReferralCopyField,
} from "@/lib/referralProgrammeCopy";

import { EMPTY_VALUE } from "../format";

/**
 * Referral offer (redesign tab 45, #4234): the page's rules, kept out of the
 * component so each one is tested on its own.
 *
 * The page reads and saves through the same endpoint as the classic Referral
 * programme page, `GET`/`PATCH /point/admin-referral-programme` (Super Admin
 * only). Nothing on the server changes.
 */

export const REFERRAL_OFFER_ENDPOINT = "/point/admin-referral-programme";

/** Every box, in the card's order. */
const FIELDS: readonly ReferralCopyField[] = REFERRAL_COPY_ROWS.flatMap(
  (row) => [row.en, row.th],
);

/** A reason the server gives for one line, as it sent it. */
export type ReferralLineError = { field: string; reason: string };

/** The one read the page draws from. A number the answer does not carry is null, never 0. */
export type ReferralOfferRead = {
  /** The inviter's share, the number in {percent}. */
  percent: number | null;
  /** How many of a friend's approved purchases pay, the number in {limit}. */
  firstPurchases: number | null;
  /** Days a newly referred friend has to make a purchase that counts. */
  windowDays: number | null;
  /** The Referral bonus switch for new sign-ups. */
  bonusOn: boolean | null;
  /** The stored sentences, raw. A field with nothing stored is absent. */
  copy: ReferralCopyDraft;
  /** Stored sentences the app refuses to serve, and why. */
  errors: ReferralLineError[];
};

/** What every box holds: all eight, always text. */
export type ReferralDraft = Record<ReferralCopyField, string>;

/** What the save sends: all eight boxes, and never a number. */
export type ReferralSaveBody = Record<ReferralCopyField, string>;

/** A refused save: the boxes as they were sent, and the server's reasons per line. */
export type ReferralRefusal = {
  draft: ReferralDraft;
  errors: readonly ReferralLineError[];
};

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function lineErrors(value: unknown): ReferralLineError[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const entry = record(item);
    return typeof entry.field === "string" &&
      typeof entry.reason === "string" &&
      entry.reason.trim()
      ? [{ field: entry.field, reason: entry.reason }]
      : [];
  });
}

/** The admin read, `ReferralProgrammeForAdmin` on the server, made safe to draw. */
export function parseReferralOffer(raw: unknown): ReferralOfferRead {
  const body = record(raw);
  const reward = record(body.reward);
  const stored = record(body.copy);
  const copy: ReferralCopyDraft = {};
  for (const field of FIELDS) {
    const value = stored[field];
    if (typeof value === "string") copy[field] = value;
  }
  return {
    percent:
      finite(body.referral_bonus_percent) ??
      finite(reward.inviter_reward_percent),
    firstPurchases: finite(reward.inviter_max_conversions),
    windowDays: finite(reward.friend_purchase_window_days),
    bonusOn:
      typeof reward.referral_bonus_enabled === "boolean"
        ? reward.referral_bonus_enabled
        : null,
    copy,
    errors: lineErrors(body.errors),
  };
}

/** A stored sentence, or null where nothing is stored (spaces count as nothing, as on the server). */
function storedText(value: string | undefined): string | null {
  return value?.trim() ? value : null;
}

/**
 * The boxes as they open: the stored sentence, or the app's own one where
 * nothing is stored. An operator edits the words members actually read, and
 * the locked words are in the box from the start, so typing cannot lose them.
 *
 * Half a stored pair opens as stored: the stored half, and the other box
 * empty. The app serves neither half, and filling the empty box with the
 * app's words would let an unrelated save complete the pair, changing what
 * members read on a line nobody touched.
 */
export function draftFromCopy(copy: ReferralCopyDraft): ReferralDraft {
  const draft = {} as ReferralDraft;
  for (const row of REFERRAL_COPY_ROWS) {
    const en = storedText(copy[row.en]);
    const th = storedText(copy[row.th]);
    draft[row.en] = en ?? (th === null ? REFERRAL_SHIPPED_COPY[row.en] : "");
    draft[row.th] = th ?? (en === null ? REFERRAL_SHIPPED_COPY[row.th] : "");
  }
  return draft;
}

function lineChanged(
  row: (typeof REFERRAL_COPY_ROWS)[number],
  draft: ReferralDraft,
  saved: ReferralDraft,
): boolean {
  return [row.en, row.th].some(
    (field) => draft[field].trim() !== saved[field].trim(),
  );
}

/** How many of the four lines differ from the saved words, either language. */
export function changedLines(
  draft: ReferralDraft,
  saved: ReferralDraft,
): number {
  return REFERRAL_COPY_ROWS.filter((row) => lineChanged(row, draft, saved))
    .length;
}

function isAppOwn(field: ReferralCopyField, text: string): boolean {
  return text === "" || text === REFERRAL_SHIPPED_COPY[field];
}

/**
 * All eight boxes, trimmed, for one PATCH: what the boxes show is what is
 * saved.
 *
 * A line nobody changed goes back as it is stored, so a save changes only the
 * lines the operator changed, and the audit trail records only those.
 *
 * A changed line sends both languages, so the pair stays whole (the server
 * refuses half a pair). A changed line whose two boxes are empty or read the
 * app's own words stores nothing: the app goes on serving its own sentence,
 * and a later change to that sentence in the app reaches members.
 */
export function saveBody(
  draft: ReferralDraft,
  stored: ReferralCopyDraft,
): ReferralSaveBody {
  const saved = draftFromCopy(stored);
  const body = {} as ReferralSaveBody;
  for (const row of REFERRAL_COPY_ROWS) {
    if (!lineChanged(row, draft, saved)) {
      body[row.en] = stored[row.en]?.trim() ?? "";
      body[row.th] = stored[row.th]?.trim() ?? "";
      continue;
    }
    const en = draft[row.en].trim();
    const th = draft[row.th].trim();
    const appOwn = isAppOwn(row.en, en) && isAppOwn(row.th, th);
    body[row.en] = appOwn ? "" : en;
    body[row.th] = appOwn ? "" : th;
  }
  return body;
}

/** `SaveReferralProgrammeDto`'s `@MaxLength` per box, the same in both languages. */
const MAX_LENGTH: Record<ReferralCopyField, number> = {
  cash_tag_en: 120,
  cash_tag_th: 120,
  cash_lead_en: 200,
  cash_lead_th: 200,
  cash_body_en: 600,
  cash_body_th: 600,
  cash_fine_en: 300,
  cash_fine_th: 300,
};

/**
 * A length as the server's `@MaxLength` counts it (validator's `isLength`):
 * UTF-16 units, less one per surrogate pair and per emoji presentation mark.
 * Each Thai vowel and tone mark is one, so Thai runs longer here than it reads.
 */
function serverLength(text: string): number {
  const presentation = text.match(/[^\uFE0F\uFE0E][\uFE0F\uFE0E]/g) ?? [];
  const pairs = text.match(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g) ?? [];
  return text.length - presentation.length - pairs.length;
}

/**
 * Field -> what is wrong, judged on what the save would send. The server
 * judges the same record and stays the authority; this is so the operator
 * sees the problem while typing. Any entry keeps Save off.
 *
 * The wording rules first, then the length the server takes: an overlong box
 * is otherwise refused before the wording rules run, in a message that names
 * no line.
 */
export function saveProblems(
  body: ReferralSaveBody,
): Partial<Record<ReferralCopyField, string>> {
  const problems = checkReferralCopyDraft(body);
  for (const field of FIELDS) {
    const length = serverLength(body[field]);
    if (problems[field] || length <= MAX_LENGTH[field]) continue;
    problems[field] =
      `Too long for the card: ${length} characters, and this line takes at most ${MAX_LENGTH[field]}. Each Thai vowel and tone mark counts as one.`;
  }
  return problems;
}

/**
 * The one message under a box, or null.
 *
 * The page's own rule first. A box that lost its locked word is skipped: the
 * BilingualFields kit already turns it red and says so. Then the server's
 * reason, but only while the box still holds the text the server judged.
 */
export function lineMessage(
  field: ReferralCopyField,
  draft: ReferralDraft,
  saved: ReferralDraft,
  problems: Partial<Record<ReferralCopyField, string>>,
  refusal: ReferralRefusal | null,
  readErrors: readonly ReferralLineError[],
): string | null {
  const problem = problems[field];
  if (problem) {
    const row = REFERRAL_COPY_ROWS.find(
      (candidate) => candidate.en === field || candidate.th === field,
    );
    const text = draft[field].trim();
    const kitSaysIt =
      row?.slot != null && text !== "" && !text.includes(`{${row.slot}}`);
    return kitSaysIt ? null : problem;
  }
  const refused = refusal?.errors.find((error) => error.field === field);
  if (refused && draft[field].trim() === refusal?.draft[field].trim()) {
    return refused.reason;
  }
  const stored = readErrors.find((error) => error.field === field);
  if (stored && draft[field].trim() === saved[field].trim()) {
    return stored.reason;
  }
  return null;
}

/** The server's per-line reasons on a refused save; none for any other failure. */
export function lineErrorsFrom(error: unknown): ReferralLineError[] {
  return lineErrors(record(error).errors);
}

/** A read the server refused (403): trying again cannot change the answer. */
export function readRefused(error: unknown): boolean {
  return record(error).status === 403;
}

/**
 * True for a stored line the app does not serve: half a pair, or words the
 * server gives a reason against. `resolveReferralProgrammeOverrides` drops
 * the whole line then, and members read the app's own sentence in both
 * languages.
 */
function storedButNotServed(
  row: (typeof REFERRAL_COPY_ROWS)[number],
  read: ReferralOfferRead,
): boolean {
  const en = storedText(read.copy[row.en]);
  const th = storedText(read.copy[row.th]);
  if (en === null && th === null) return false;
  return (
    en === null ||
    th === null ||
    read.errors.some(
      (error) => error.field === row.en || error.field === row.th,
    )
  );
}

function listOf(labels: readonly string[]): string {
  if (labels.length < 2) return labels[0] ?? "";
  return `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}`;
}

/**
 * The words the card shows. A changed line shows the boxes, which is what the
 * save would put out. A stored line the app does not serve, while nobody has
 * changed it, shows the app's own words, which is what members read today,
 * and the note names it.
 */
export function previewWords(
  draft: ReferralDraft,
  saved: ReferralDraft,
  read: ReferralOfferRead,
): { draft: ReferralDraft; note: string | null } {
  const shown = { ...draft };
  const labels: string[] = [];
  for (const row of REFERRAL_COPY_ROWS) {
    if (lineChanged(row, draft, saved) || !storedButNotServed(row, read)) {
      continue;
    }
    shown[row.en] = REFERRAL_SHIPPED_COPY[row.en];
    shown[row.th] = REFERRAL_SHIPPED_COPY[row.th];
    labels.push(row.label);
  }
  const note =
    labels.length === 0
      ? null
      : `Members read the app's own words for ${listOf(labels)}, so the card shows those. The stored words are not served until ${labels.length === 1 ? "that line is" : "those lines are"} fixed.`;
  return { draft: shown, note };
}

/**
 * Why members do not see the card, or null while they do. The app draws the
 * cash card only while the Referral bonus switch is the literal true and the
 * share is payable, above 0 and at most 100 (`referralCashBonusPercent` and
 * `payablePercent` in the app).
 */
export function cardNotice(read: ReferralOfferRead): string | null {
  if (read.bonusOn === false) {
    return "Members do not see this card while the Referral bonus is off. It shows here as they will read it once the bonus is on.";
  }
  if (read.bonusOn === null) {
    return "The read does not say whether the Referral bonus is on. Members see this card only while it is on.";
  }
  const { percent } = read;
  if (percent === null) {
    return "The read does not carry the inviter's share. Members see this card only while the share is above 0% and at most 100%.";
  }
  if (percent <= 0 || percent > 100) {
    return `Members do not see this card while the inviter's share is ${percent}%. It shows only above 0% and up to 100%.`;
  }
  return null;
}

export type ReferralCardText = {
  value: string;
  tag: string;
  lead: string;
  body: string;
  fine: string;
};

/**
 * The card in one language, numbers filled from the read. An emptied box
 * previews the app's own sentence, which is what members would get. A number
 * the read did not carry stays as its locked word, never a guess.
 */
export function cardPreview(
  draft: ReferralDraft,
  language: "en" | "th",
  numbers: { percent: number | null; limit: number | null },
): ReferralCardText {
  const fill = (text: string) =>
    text.replace(/\{(percent|limit)\}/g, (token, key: "percent" | "limit") => {
      const value = numbers[key];
      return value === null ? token : String(value);
    });
  const [tag, lead, body, fine] = REFERRAL_COPY_ROWS.map((row) => {
    const field = row[language];
    return fill(draft[field].trim() || REFERRAL_SHIPPED_COPY[field]);
  });
  return {
    value: numbers.percent === null ? EMPTY_VALUE : `${numbers.percent}%`,
    tag,
    lead,
    body,
    fine,
  };
}

export type OtherPageFact = { label: string; value: string; muted?: true };

const NOT_YET = "Not available yet";

/** "Set on other pages": the numbers the card quotes, read only. */
export function otherPageFacts(read: ReferralOfferRead): OtherPageFact[] {
  const fact = (label: string, value: string | null): OtherPageFact =>
    value === null ? { label, value: NOT_YET, muted: true } : { label, value };
  const { percent, firstPurchases, windowDays, bonusOn } = read;
  return [
    fact(
      "Inviter's share",
      percent === null ? null : `${percent}% of a friend's cashback`,
    ),
    fact(
      "Paid on a friend's first",
      firstPurchases === null
        ? null
        : `${firstPurchases} approved ${firstPurchases === 1 ? "purchase" : "purchases"}`,
    ),
    fact(
      "Purchase window",
      windowDays === null
        ? null
        : `${windowDays} ${windowDays === 1 ? "day" : "days"} from signing up`,
    ),
    fact(
      "Referral bonus",
      bonusOn === null
        ? null
        : bonusOn
          ? "On for new sign-ups"
          : "Off for new sign-ups",
    ),
  ];
}
