/**
 * "Who invited you?" — the friend's own answer (owner call 2026-09-17).
 *
 * The form this replaces asked the INVITER to name a friend, which is the one
 * attribution nobody vouches for: the friend is never asked, so anybody who
 * knows a member's email can attach themselves and take a share of that
 * member's cashback. The owner accepted that trade knowingly, and then found
 * the better question — ask the friend.
 *
 * It is not the friend-side CLAIM FORM that was removed this morning, and the
 * distinction is the whole reason this exists. That asked somebody with nothing
 * to gain to file a request. This asks them one question, once, and the person
 * who does gain — the inviter — is the one who will chase them to answer it.
 * The owner's rule throughout: their earning, their effort.
 *
 * WHY THIS IS THE STRONGEST EVIDENCE WE CAN COLLECT. A route row is an
 * observation and cannot be faked from outside, but it is still only a
 * coincidence of clicks. A friend naming their inviter is the one person with
 * no incentive to lie, deliberately saying so. A report by the inviter is the
 * only kind where nobody vouches at all.
 *
 * NOTHING HERE PAYS ANYBODY, and nothing here overwrites an existing inviter.
 * It decides; `creditReferralClaimNow` writes, carrying the same condition in
 * its update filter that every other path does.
 */

/**
 * Thirty days from the account being created.
 *
 * Deliberately the SAME window the founder set for links on 2026-08-11 rather
 * than a second number of my own. Two windows answering one question would
 * credit the same friend differently depending on which door they came
 * through, and nobody would be able to say which was right.
 */
export const REFERRAL_NAME_INVITER_WINDOW_DAYS = 30;

const MS_DAY = 86_400_000;

/**
 * How far up the named inviter's own chain the loop guard looks. The same
 * limit as the admin repair's guard (`referral-attribution-repair.ts`), so
 * both doors that write `referred_by` refuse the same loops.
 */
export const REFERRAL_NAME_INVITER_CHAIN_WALK_LIMIT = 25;

/**
 * `referral_cycle`: the member named somebody they themselves invited,
 * directly or further down ("That person joined through your invite, so they
 * can't be your inviter."). Recording it would make each the other's inviter.
 */
export type ReferralNameInviterRefusal =
  | 'not_found'
  | 'self_referral'
  | 'already_referred'
  | 'window_closed'
  | 'referral_cycle';

export type ReferralNameInviterDecision =
  { ok: true } | { ok: false; reason: ReferralNameInviterRefusal };

export interface ReferralNameInviterInput {
  friendId: string;
  /** Who the typed code resolved to, or null when it resolved to nobody. */
  resolvedInviterId?: string | null;
  /** `User.referred_by` exactly as stored. */
  referredBy?: unknown;
  accountCreatedAt?: unknown;
  now: Date;
  windowDays?: number;
  /**
   * Whether the named inviter's own chain (`referred_by` upwards) reaches the
   * friend — see `inviterChainReaches`. Omitted means not known to.
   */
  inviterChainReachesFriend?: boolean;
}

export function decideNameInviter(
  input: ReferralNameInviterInput,
): ReferralNameInviterDecision {
  /*
   * Check order IS message priority. "We do not know that code" is the only
   * refusal the friend can do anything about, so it is answered before
   * anything about the state of their account.
   */
  const inviterId =
    typeof input.resolvedInviterId === 'string'
      ? input.resolvedInviterId.trim()
      : '';
  if (!inviterId) return { ok: false, reason: 'not_found' };

  if (inviterId === input.friendId.trim()) {
    return { ok: false, reason: 'self_referral' };
  }

  const existing =
    typeof input.referredBy === 'string' ? input.referredBy.trim() : '';
  if (existing) return { ok: false, reason: 'already_referred' };

  const days = input.windowDays ?? REFERRAL_NAME_INVITER_WINDOW_DAYS;
  const joined = dateOrNull(input.accountCreatedAt);
  /*
   * An unreadable join date closes the door rather than opening it forever.
   * Nobody is harmed by being told to use the inviter's report instead; an
   * unlimited window reached by accident is a hole nobody would ever see.
   */
  if (!joined) return { ok: false, reason: 'window_closed' };
  if (input.now.getTime() - joined.getTime() > days * MS_DAY) {
    return { ok: false, reason: 'window_closed' };
  }

  /*
   * Last, on purpose. It is the only refusal that needs reads beyond the
   * friend's own row, so callers walk the chain only once every cheaper answer
   * has said yes; and every earlier refusal is one the friend should hear
   * first — a loop is only worth mentioning to somebody who could otherwise
   * have been credited.
   */
  if (input.inviterChainReachesFriend === true) {
    return { ok: false, reason: 'referral_cycle' };
  }

  return { ok: true };
}

const OBJECT_ID_HEX = /^[a-f0-9]{24}$/;

function idOrEmpty(value: unknown): string {
  if (typeof value !== 'string') return '';
  const id = value.trim().toLowerCase();
  return OBJECT_ID_HEX.test(id) ? id : '';
}

/**
 * Does `startId`'s inviter chain (`referred_by` → `referred_by` …) contain
 * `targetId`? Read-only and bounded: at most
 * `REFERRAL_NAME_INVITER_CHAIN_WALK_LIMIT` reads, and it stops early at the top
 * of the chain, at an id that is missing or not an ObjectId, or at a loop that
 * does not include the target. A reader failure is thrown, never read as "no
 * loop", so the caller refuses rather than credits on a guess.
 *
 * `readReferredBy` returns the member's stored `referred_by` (or nothing when
 * the member does not exist).
 */
export async function inviterChainReaches(
  readReferredBy: (userId: string) => Promise<unknown>,
  startId: string,
  targetId: string,
  limit: number = REFERRAL_NAME_INVITER_CHAIN_WALK_LIMIT,
): Promise<boolean> {
  const target = idOrEmpty(targetId);
  let cursor = idOrEmpty(startId);
  if (!target || !cursor) return false;

  const seen = new Set<string>([cursor]);
  for (let hop = 0; hop < limit; hop += 1) {
    const next = idOrEmpty(await readReferredBy(cursor));
    if (!next) return false;
    if (next === target) return true;
    if (seen.has(next)) return false;
    seen.add(next);
    cursor = next;
  }
  return false;
}

function dateOrNull(value: unknown): Date | null {
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value : null;
  }
  if (typeof value !== 'string' || !value.trim()) return null;
  const at = new Date(value);
  return Number.isFinite(at.getTime()) ? at : null;
}
