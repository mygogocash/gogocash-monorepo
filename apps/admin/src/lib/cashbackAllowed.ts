/**
 * #3112: "Partner allows cashback" has no default. The API stores `true`
 * (Yes), `false` (No) or `null` (not answered yet); rows from before the
 * question have no field. The admin treats anything but a Yes/No as not
 * answered, because approving or switching a programme on needs an answer
 * on record (the API refuses with 409 CASHBACK_ALLOWED_UNANSWERED).
 */
export function cashbackAllowedAnswer(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

/** Why Approve is off on the review page until the question is answered. */
export const CASHBACK_ALLOWED_APPROVE_REASON =
  "Answer “Partner allows cashback” before approving.";

/** Why an Off programme's Live switch cannot be turned on yet. */
export const CASHBACK_ALLOWED_SWITCH_ON_REASON =
  "Answer “Partner allows cashback” before switching this on.";

/**
 * #5526: why the redesign program page's Live switch stays off for a
 * programme answered No. That page switches a programme on only on a Yes, so
 * "answer first" would be wrong here. Program rules is where that page
 * changes the answer (its save also stores it on the programme).
 */
export const CASHBACK_NOT_ALLOWED_SWITCH_ON_REASON =
  "“Partner allows cashback” is No on this program, so it cannot be switched on. Change it in Program rules.";

/** Why Create Brand refuses a discovered campaign until it is answered. */
export const CASHBACK_ALLOWED_ATTACH_REASON =
  "Answer “Partner allows cashback” before attaching this campaign.";

/**
 * #3112: approving or attaching can save the answer only while none is
 * stored (the API answers 409 CASHBACK_ALLOWED_ALREADY_ANSWERED otherwise),
 * so those screens show a stored answer read only with this note.
 */
export const CASHBACK_ALLOWED_CHANGE_ON_BRAND_PAGE =
  "Already answered. Change “Partner allows cashback” on the brand page.";
