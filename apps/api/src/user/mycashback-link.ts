/**
 * Single authority for "which MyCashback accounts may settle money for a user" (#810).
 *
 * BACKGROUND — why this file exists
 * Money used to settle against a *recomputed heuristic*: `usermycashbacks` were
 * matched per request by `phoneNumber` (two Thai formats) with a case-insensitive
 * `email` fallback, and every matching document's balance was aggregated. The
 * resulting ids were stamped onto the companion withdraw document and later
 * deducted. Consequences measured on production (2026-07-25, 746 users vs
 * 1,410,613 MyCashback accounts):
 *   - 47 users (6.3%) matched MORE THAN ONE distinct MyCashback account;
 *   - 22 of those matched two or more *funded* accounts;
 *   - 11 settled withdrawals had aggregated 2-3 distinct accounts.
 * Reconciliation found those 11 to be one person's migration duplicates rather
 * than cross-person attribution, but nothing in the code *prevented* the
 * cross-person case: `phoneNumber` is a recycled Thai mobile, and
 * `UserMyCashback.buyerId` is unique per account, so a recycled number silently
 * re-targets whose balance you inherit. There was no consent step.
 *
 * Note that verifying the phone does NOT fix this. `claimVerifiedPhone` writes
 * `mobile` and `verified_phone_e164` to the same value, so the "verified" field
 * is exactly as recycled as the legacy one. Phone possession is not evidence of
 * MyCashback account ownership.
 *
 * THE RULE
 * Money may only settle against an EXPLICIT, PERSISTED link recorded on the user
 * (`mycashback_linked_ids`). No inference, no matching, no fallback. A user with
 * no link has no withdrawable MyCashback balance and nothing to deduct — both
 * sides of the ledger read this same resolver, so they can never disagree.
 *
 * One MyCashback account may be linked to AT MOST ONE user, enforced by the
 * `uniq_user_mycashback_linked_id` unique index on `mycashback_linked_ids`.
 * Without it two users could hold the same id and each withdraw against the same
 * balance, paying out the same real money twice.
 *
 * Deliberately fails CLOSED: an unlinked user sees a zero balance instead of
 * someone else's money. Linking is an explicit operation, and the only writer
 * today is scripts/backfill-mycashback-links.ts — the audited one-time backfill
 * of provably unambiguous matches. There is no admin or self-service link flow
 * yet, so the users that backfill reports as ambiguous, contested (two users
 * resolving to one account) or unmatched stay unlinked, and therefore have
 * nothing to withdraw, until one is built.
 */
import { Types } from 'mongoose';

/** The shape this resolver needs — any lean or hydrated user document satisfies it. */
export type MyCashbackLinkableUser = {
  mycashback_linked_ids?: (Types.ObjectId | string)[] | null;
};

/**
 * The MyCashback account ids this user may settle against.
 *
 * Returns an empty array for an unlinked user, which every caller must treat as
 * "no MyCashback balance and nothing to deduct" — never as "fall back to
 * matching". Invalid ids are dropped rather than throwing, so one malformed
 * legacy value cannot 500 a withdrawal check.
 */
export function resolveLinkedMyCashbackIds(
  user: MyCashbackLinkableUser | null | undefined,
): Types.ObjectId[] {
  const raw = user?.mycashback_linked_ids;
  if (!Array.isArray(raw) || raw.length === 0) {
    return [];
  }

  const seen = new Set<string>();
  const ids: Types.ObjectId[] = [];
  for (const value of raw) {
    if (value === null || value === undefined) continue;
    const asString = String(value);
    if (!Types.ObjectId.isValid(asString) || seen.has(asString)) continue;
    seen.add(asString);
    ids.push(new Types.ObjectId(asString));
  }
  return ids;
}

/** True when this user has at least one explicitly linked MyCashback account. */
export function hasLinkedMyCashback(
  user: MyCashbackLinkableUser | null | undefined,
): boolean {
  return resolveLinkedMyCashbackIds(user).length > 0;
}

/**
 * The same rule read backwards: the `users` filter selecting whoever OWNS this
 * MyCashback account.
 *
 * Admin surfaces are keyed on a `UserMyCashback` `_id` (opening
 * `/withdraw/<mycashbackId>?from=mycashback`), so they need the inverse of
 * `resolveLinkedMyCashbackIds` — and it must be the same rule, or the two
 * directions can disagree about who a balance belongs to. Matching the array
 * field against a single id selects users whose link set CONTAINS it, and the
 * `uniq_user_mycashback_linked_id` index guarantees at most one such user, so
 * the result is exact and single-valued rather than "the first arbitrary match".
 *
 * Returns null for a malformed id, which callers must treat as "no owner" —
 * never as a licence to fall back to matching a phone number or an email.
 * An account no user holds is UNCLAIMED: it has no withdrawable balance,
 * because there is nobody authorised to withdraw it.
 */
export function buildMyCashbackLinkOwnerFilter(
  mycashbackId: Types.ObjectId | string | null | undefined,
): { mycashback_linked_ids: Types.ObjectId } | null {
  if (mycashbackId === null || mycashbackId === undefined) {
    return null;
  }
  const asString = String(mycashbackId);
  if (!Types.ObjectId.isValid(asString)) {
    return null;
  }
  return { mycashback_linked_ids: new Types.ObjectId(asString) };
}
