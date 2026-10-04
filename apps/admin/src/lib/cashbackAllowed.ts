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
