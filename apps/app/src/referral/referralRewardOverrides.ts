import type {
  ReferralCopyLine,
  ReferralRewardCard,
} from "@mobile/referral/referralRewardCards";

/**
 * The operator's own sentences for the cash reward, laid over the ones that
 * ship with the app.
 *
 * An override layer on purpose. Every line still exists in the app in three
 * languages, so an absent field, a failed fetch and an endpoint that is not
 * deployed yet all mean the same thing: the built-in copy stands. That is what
 * makes the admin page safe to release before anyone has typed into it.
 *
 * These strings arrive ALREADY RESOLVED for one language and must never be
 * passed through `tc()`. `tc()` finds a translation by its English text, and an
 * operator's new sentence is a key no catalogue holds — so it would render the
 * English they typed to every reader, silently, and only once they had edited
 * it. The screen renders these verbatim.
 */

export type ReferralCopySlot = "tag" | "lead" | "body" | "fine";

export type ReferralOverrideSet = Partial<Record<ReferralCopySlot, string>>;

export interface ReferralCopyOverridePayload {
  en: ReferralOverrideSet;
  th: ReferralOverrideSet;
}

export type ReferralOverrideLocale = keyof ReferralCopyOverridePayload;

/**
 * Which written language a reader gets.
 *
 * Vietnamese resolves to English, and that is the deliberate half. Vietnamese
 * has no editable field — the owner scoped this to English and Thai on
 * 2026-09-10 — so falling back to the app's shipped Vietnamese would leave a
 * Vietnamese reader on the PREVIOUS offer while everyone else read the new one.
 * Two live promises is worse than one promise in the wrong language, because
 * only the second is visible to whoever changed it.
 */
export function pickReferralOverrideLocale(
  locale: string | null | undefined,
): ReferralOverrideLocale {
  const language = String(locale ?? "")
    .trim()
    .toLowerCase()
    .split(/[-_]/)[0];
  return language === "th" ? "th" : "en";
}

function overridden(
  line: ReferralCopyLine,
  replacement: string | undefined,
): ReferralCopyLine {
  const text = typeof replacement === "string" ? replacement.trim() : "";
  if (!text) return line;
  /*
   * `values` travels with the new text. The engine's numbers live there, not in
   * the sentence, so dropping them would leave "{percent}" on screen — the one
   * failure an operator could not diagnose from the admin page, because their
   * own preview would have looked right.
   */
  return line.values
    ? { text, values: line.values, verbatim: true as const }
    : { text, verbatim: true as const };
}

/**
 * Apply the operator's sentences to the cash row, leaving everything else.
 *
 * The points row is untouched: it belongs to a quest, its wording is edited
 * where the quest is edited, and an operator changing the cash offer has no
 * reason to be rewriting it from here.
 */
export function applyReferralCopyOverrides(
  cards: readonly ReferralRewardCard[],
  payload: ReferralCopyOverridePayload | null | undefined,
  locale: string | null | undefined,
): readonly ReferralRewardCard[] {
  const set = payload?.[pickReferralOverrideLocale(locale)];
  if (!set) return cards;

  return cards.map((card) => {
    if (card.kind !== "cash") return card;
    return {
      ...card,
      tag: overridden(card.tag, set.tag),
      lead: { ...card.lead, label: overridden(card.lead.label, set.lead) },
      body: overridden(card.body, set.body),
      fine: card.fine ? overridden(card.fine, set.fine) : card.fine,
    };
  });
}
