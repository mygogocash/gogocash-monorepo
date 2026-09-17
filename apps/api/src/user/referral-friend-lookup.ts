import { isValidObjectId } from 'mongoose';

import { normalizeThaiPhone } from './mycashback-claim';
import type { ReferralClaimMethod } from './referral-claim';

/**
 * Turning what an inviter typed into something we can look a friend up by.
 *
 * Pure on purpose: no database, no network. It decides only whether the typed
 * value is a WELL-FORMED example of the thing the inviter said it was, and what
 * exact stored values to compare against. Whether an account exists is the
 * caller's question, answered by an indexed query on what comes back here.
 *
 * Nothing here is ever stored. We already hold the friend's email and phone on
 * their own account, so keeping a second copy of a contact detail in the claims
 * collection would add PDPA surface for no gain. The claim records WHICH of the
 * three was used and the account it resolved to — enough for an operator to
 * judge it, and nothing more.
 *
 * `null` means "not a usable value of that kind". The caller turns that into
 * the same "we could not find an account" answer a real miss gets: a form that
 * distinguished "malformed" from "no such member" would be a slightly better
 * oracle for someone probing, and no better for an inviter who mistyped.
 */

export type ReferralFriendQuery =
  | {
      by: 'email';
      /**
       * Exact stored values to match. Two, because the column holds mixed case
       * and a case-insensitive regex cannot use the index — the same reason the
       * MyCashback claim path compares candidates rather than matching loosely.
       */
      candidates: string[];
    }
  | { by: 'phone'; e164: string }
  | { by: 'user_id'; userId: string };

/** Loose on purpose: the stored value decides, not a regex nobody can maintain. */
function looksLikeEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@.]+\.[^\s@]+$/.test(value);
}

export function referralFriendQuery(
  method: ReferralClaimMethod,
  value: unknown,
): ReferralFriendQuery | null {
  const typed = typeof value === 'string' ? value.trim() : '';
  if (!typed) return null;

  if (method === 'email') {
    if (!looksLikeEmail(typed)) return null;
    const lowered = typed.toLowerCase();
    const candidates = lowered === typed ? [typed] : [typed, lowered];
    return { by: 'email', candidates };
  }

  if (method === 'phone') {
    // Reuses the normaliser the MyCashback money path already trusts, which
    // accepts both the national and E.164 shapes Thai numbers reach us in and
    // refuses the ambiguous ones rather than guessing a prefix.
    const e164 = normalizeThaiPhone(typed);
    return e164 ? { by: 'phone', e164 } : null;
  }

  // The User ID a member reads off their own profile page is the account's own
  // identifier, so anything that is not one cannot match a member.
  if (!isValidObjectId(typed)) return null;
  return { by: 'user_id', userId: typed };
}

/**
 * What the inviter's own list shows back to them, instead of the detail itself.
 *
 * A report has to be recognisable — somebody with two open reports must be able
 * to tell which is which — but the list is the only reason we would keep a
 * contact detail at all, and "recognisable" needs far less than the whole
 * thing. So the mask is what gets stored; the typed value never is.
 *
 * It is deliberately lossy in the direction that matters: enough of the front
 * of an address to recognise, never enough to send anything to.
 */
export function maskReferralClaimValue(
  method: ReferralClaimMethod,
  value: unknown,
): string {
  const typed = typeof value === 'string' ? value.trim() : '';
  if (!typed) return '';

  if (method === 'phone') {
    // The shape a Thai number is recognised by: the operator prefix and the
    // last four. The middle is the part that identifies a person.
    const digits = typed.replace(/\D/g, '');
    if (digits.length < 7) return '•••';
    return `${digits.slice(0, 3)}•••${digits.slice(-4)}`;
  }

  if (method === 'user_id') {
    // Matches the mask the invitations list already shows for a member with no
    // username, so the two read as the same kind of thing.
    return `•••${typed.slice(-4)}`;
  }

  // Email: the local part is what somebody recognises, the domain is what makes
  // it deliverable. Keep a little of the first, none of the second.
  const [local = ''] = typed.split('@');
  return `${local.slice(0, 6)}•••`;
}
