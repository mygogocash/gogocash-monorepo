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
 * REPRESENTATION (#3180)
 * `uniq_user_mycashback_linked_id` and every ownership lookup
 * (`buildMyCashbackLinkOwnerFilter` and the claim, adjudication and
 * stranded-account queries) compare BSON values, so they see only ObjectId
 * elements. The schema types the field as `[ObjectId]`, and every writer writes
 * ObjectIds: the backfill, resolve-gaps and adjudicate scripts, the admin
 * adjudication, and both claim services. This resolver must nevertheless keep
 * accepting string elements, because dropping one would hide a real link. The
 * standing check is `npm run audit:usermycashbacks-governance`
 * (`linkedIdTypeDistribution`), with the D0 census
 * `cross_user_collisions.normalised_only` on the archive. The draft Postgres
 * DDL (`packages/db/ddl/draft/identity.sql`) keys
 * `identity.mycashback_link_owner` on the lowercase hex.
 *
 * Deliberately fails CLOSED: an unlinked user sees a zero balance instead of
 * someone else's money. Linking is an explicit operation, performed only by
 * the writers listed above: the audited backfill of provably unambiguous
 * matches, the gap-resolution and adjudication scripts, the admin
 * adjudication, and the self-service and admin claim flows. A user none of
 * them has linked stays unlinked, and therefore has nothing to withdraw.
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
 *
 * De-duplicates on the canonical lowercase hex (#3180), so an ObjectId and its
 * 24-hex string in any letter case are one account and yield one id, in order
 * of first appearance.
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
    if (!Types.ObjectId.isValid(asString)) continue;
    const id = new Types.ObjectId(asString);
    const key = id.toHexString();
    if (seen.has(key)) continue;
    seen.add(key);
    ids.push(id);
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
