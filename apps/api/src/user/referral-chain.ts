import { Types } from 'mongoose';

import {
  resolveMergedUserId,
  storedObjectId,
  type MergeLinkRow,
} from './merged-account';

/**
 * The inviter-chain walk behind every door that writes `User.referred_by`
 * (#2608).
 *
 * A loop is two members each recorded as the other's inviter, directly or
 * through people in between. Both then earn on each other, which is the one
 * shape of referral the owner never meant to pay. Recording `inviter` as
 * `friend`'s inviter closes a loop exactly when `friend` already sits
 * somewhere above `inviter` — so every door asks the same question, here:
 * does `inviter`'s own chain reach `friend`?
 *
 * ONE COPY. The admin repair and the friend's "Who invited you?" each grew
 * their own walk, and the inviter's report and the nightly matcher had none.
 * Five doors with three answers is how A↔B got through; they now share this.
 *
 * FAIL CLOSED. A walk that runs out of reads has not shown the chain is
 * loop-free, only that it stopped looking, so it answers `too_deep` and the
 * boolean form refuses on it. A reader failure throws rather than reading as
 * "no loop". Nobody is harmed by an inviter not being recorded today; a loop
 * recorded by accident pays both members on each other indefinitely.
 */

/**
 * How many reads a walk may make. The figure both earlier guards already used,
 * so no door refuses differently from before except at the limit itself.
 */
export const REFERRAL_CHAIN_WALK_LIMIT = 25;

/**
 * `clear` — the chain tops out (or meets an id nobody can follow) without
 * reaching the target. `reaches` — it does: recording would close a loop.
 * `too_deep` — the limit ran out first, so nobody can say.
 */
export type InviterChainVerdict = 'clear' | 'reaches' | 'too_deep';

/** Returns the member's stored `referred_by`, or nothing for no member. */
export type ReferredByRead = (userId: string) => Promise<unknown>;

const OBJECT_ID_HEX = /^[a-f0-9]{24}$/;

function idOrEmpty(value: unknown): string {
  if (typeof value !== 'string') return '';
  const id = value.trim().toLowerCase();
  return OBJECT_ID_HEX.test(id) ? id : '';
}

/**
 * Walk `startId`'s inviter chain (`referred_by` → `referred_by` …) looking for
 * `targetId`. Read-only, at most `limit` reads.
 *
 * Stops early at the top of the chain, at a stored value that is not an
 * account id (nothing else can follow it either), or at a loop already above
 * the start that does not include the target — pointing into an existing loop
 * adds none through the target. Ids are compared lowercased and trimmed.
 */
export async function walkInviterChain(
  readReferredBy: ReferredByRead,
  startId: string,
  targetId: string,
  limit: number = REFERRAL_CHAIN_WALK_LIMIT,
): Promise<InviterChainVerdict> {
  const target = idOrEmpty(targetId);
  let cursor = idOrEmpty(startId);
  if (!target || !cursor) return 'clear';

  const seen = new Set<string>([cursor]);
  for (let hop = 0; hop < limit; hop += 1) {
    const next = idOrEmpty(await readReferredBy(cursor));
    if (!next) return 'clear';
    if (next === target) return 'reaches';
    if (seen.has(next)) return 'clear';
    seen.add(next);
    cursor = next;
  }
  return 'too_deep';
}

/**
 * Whether recording `startId` as `targetId`'s inviter must be refused: true
 * when the chain reaches the target AND when the walk ran out before it could
 * tell (fail closed). Doors that word the two differently use
 * `walkInviterChain` instead.
 */
export async function inviterChainReaches(
  readReferredBy: ReferredByRead,
  startId: string,
  targetId: string,
  limit: number = REFERRAL_CHAIN_WALK_LIMIT,
): Promise<boolean> {
  return (
    (await walkInviterChain(readReferredBy, startId, targetId, limit)) !==
    'clear'
  );
}

/** The one read a walk needs from the member collection. */
export interface ReferredByLookup {
  findById(id: unknown): {
    select(fields: string): {
      lean(): { exec(): Promise<unknown> };
    };
  };
}

/**
 * What one hop reads: `findById(id).select('_id referred_by
 * merged_into_user_id').lean()` on MongoDB. A store that is not MongoDB
 * returns the same shape, raw, or the walk cannot follow a merge.
 */
export type InviterRow = MergeLinkRow & { referred_by?: unknown };

/** One member's {@link InviterRow} by id, or null for no member. */
export type InviterRowRead = (id: Types.ObjectId) => Promise<InviterRow | null>;

/** One member's `_id`, `referred_by` and merge pointer, read raw. */
function readInviterRow(
  userModel: ReferredByLookup,
  id: Types.ObjectId,
): Promise<InviterRow | null> {
  return userModel
    .findById(id)
    .select('_id referred_by merged_into_user_id')
    .lean()
    .exec() as Promise<InviterRow | null>;
}

/** `load`, asked at most once per id: a later ask gets the first answer. */
function onceEach(load: InviterRowRead): InviterRowRead {
  const rows = new Map<string, Promise<InviterRow | null>>();
  return (id) => {
    const key = id.toHexString();
    let row = rows.get(key);
    if (!row) {
      row = load(id);
      rows.set(key, row);
    }
    return row;
  };
}

/**
 * The inviter rows one decision reads, each member at most once (#9096).
 * The kept-account lookup and the loop walk take the same rows, so the walk
 * never reads again an account the lookup has read, and both judge the same
 * row. Make one per friend or claim: the write's own re-walk reads afresh.
 */
export function inviterRows(userModel: ReferredByLookup): InviterRowRead {
  return onceEach((id) => readInviterRow(userModel, id));
}

/**
 * The account an inviter id names once merges are followed (#9096): the
 * kept account's id when the inviter was merged into another account,
 * otherwise `inviterId` exactly as given. An id with no account behind it,
 * or a value that is not an id, also comes back unchanged, for the caller's
 * own rule on an unknown inviter.
 *
 * A claim's inviter and a referral code's owner go through this before the
 * loop guard walks from them and before anything is written, so a closed
 * account is never recorded as an inviter and a loop that closes only
 * through the kept account is still caught. A merge link that cannot be
 * followed throws `MergedAccountUnresolvedError`; never read it as "not
 * merged". `rows` are the decision's {@link inviterRows}; the walk after it
 * reads through the same ones (`referredByReaderFrom(rows)`).
 */
export async function keptInviterId(
  rows: InviterRowRead,
  inviterId: string,
): Promise<string> {
  const start = storedObjectId(inviterId.trim());
  if (!start) return inviterId;
  const kept = await resolveMergedUserId(start, rows);
  return kept.equals(start) ? inviterId : kept.toHexString();
}

/**
 * One hop of the walk against the member collection: `_id`, `referred_by`
 * and the merge pointer only, never the rest of the member.
 *
 * #4336 review round 1 money L3: an inviter that was merged into another
 * account is that account (`referred_by` keeps naming the closed one), so a
 * hop follows the merge pointer before the walk compares it. Otherwise a
 * loop through a merged account (K invited by C, C merged into K) was
 * "clear". The pointer is read raw (lean), and a merge link that cannot be
 * followed throws, so the walk fails closed. Each walk reads a row once.
 */
export function referredByReader(userModel: ReferredByLookup): ReferredByRead {
  return referredByReaderFrom((id) => readInviterRow(userModel, id));
}

/**
 * {@link referredByReader} over any one-member read that returns the same
 * row, merge pointer raw. The admin attribution repair reads members through
 * its own store, inside its transaction, and its walk follows merges the
 * same way (#9096).
 */
export function referredByReaderFrom(load: InviterRowRead): ReferredByRead {
  const read = onceEach(load);
  return async (userId: string) => {
    if (!Types.ObjectId.isValid(userId)) return null;
    const row = await read(new Types.ObjectId(userId));
    const next = row?.referred_by ?? null;
    const nextId =
      typeof next === 'string' ? storedObjectId(next.trim()) : null;
    if (!nextId) return next;
    return (await resolveMergedUserId(nextId, read)).toHexString();
  };
}
