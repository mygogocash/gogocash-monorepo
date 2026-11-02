import { Types, type ClientSession, type Model } from 'mongoose';
import type { User } from './schemas/user.schema';

/**
 * #4336 slice C: following `users.merged_into_user_id` from a CLOSED account
 * to the account it was merged into (the KEPT account).
 *
 * The admin merge (slice B) stamps the closed account with the kept account's
 * id and never clears it. Everything that can still arrive for the closed
 * account (a sign-in with one of its methods, a partner order for one of its
 * clicks, a friend using its invite code, its inviter's bonus lookup) follows
 * the pointer to the kept account. Merges chain: A into B and later B into C
 * lands on C.
 *
 * Forwarding reads data, not the MEMBER_MERGE_ENABLED switch (AC 16): with
 * the switch off nothing writes a pointer, so every lookup ends on the
 * account it started from.
 *
 * Every failure is CLOSED (#5165 L4). A pointer that is not an id, a chain
 * that loops, one longer than {@link MERGE_CHAIN_MAX_HOPS}, or one that names
 * an account that does not exist throws {@link MergedAccountUnresolvedError}.
 * No caller may read that as "not merged": that would sign a member in to an
 * emptied account or land money on it.
 */

/**
 * The most merges one lookup follows. A real chain is one or two hops (a
 * member with three sign-ups); the cap only bounds the reads a corrupt chain
 * can cost before it is refused.
 */
export const MERGE_CHAIN_MAX_HOPS = 8;

/** The two fields a chain step reads. Callers may pass a fuller row. */
export type MergeLinkRow = {
  _id: unknown;
  merged_into_user_id?: unknown;
};

/** Reads one account by id; null when there is none. */
export type MergeLinkLoader<T extends MergeLinkRow> = (
  id: Types.ObjectId,
) => Promise<T | null>;

/** The two fields a merge-link read projects. */
export const MERGE_LINK_PROJECTION = {
  _id: 1,
  merged_into_user_id: 1,
} as const;

/**
 * #5165 L4 (review round 1 on #5196, F2 and money L4): the one way to read a
 * merge link. The pointer must be read RAW, with `.lean()`: a full Mongoose
 * document casts `merged_into_user_id` to an ObjectId when it loads and drops
 * a value it cannot cast (a name, a blank, a number, an object), so a broken
 * pointer would read as "not merged" and the caller would fail open. Every
 * forwarding decision reads its rows through this loader, never from a
 * document some other lookup returned.
 */
export function rawMergeLinkLoader(
  userModel: Pick<Model<User>, 'findById'>,
  session?: ClientSession | null,
): MergeLinkLoader<MergeLinkRow> {
  return async (id) =>
    (await userModel.findById(id, MERGE_LINK_PROJECTION, {
      lean: true,
      ...(session ? { session } : {}),
    })) as unknown as MergeLinkRow | null;
}

export type MergedPointer =
  | { state: 'none' }
  | { state: 'merged'; into: Types.ObjectId }
  | { state: 'malformed' };

export type MergedAccountUnresolvedReason =
  'malformed' | 'cycle' | 'too_deep' | 'missing';

/**
 * A merge pointer that cannot be followed. `at` is the account id the walk
 * stopped on; the message names only the reason and that id, never the
 * stored value (it could be anything).
 */
export class MergedAccountUnresolvedError extends Error {
  readonly name = 'MergedAccountUnresolvedError';

  constructor(
    readonly reason: MergedAccountUnresolvedReason,
    readonly at: string,
  ) {
    super(`Merged account link unresolved (${reason}) at user ${at}`);
  }
}

const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

function isObjectId(value: unknown): value is Types.ObjectId {
  if (value instanceof Types.ObjectId) return true;
  // A lean read through another bson copy is still an ObjectId.
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { _bsontype?: unknown })._bsontype === 'ObjectId' &&
    typeof (value as { toHexString?: unknown }).toHexString === 'function'
  );
}

/**
 * An id as an ObjectId: an ObjectId, or its 24-hex string form in either case
 * (#2867: a path can hold both). Anything else is null.
 */
export function storedObjectId(value: unknown): Types.ObjectId | null {
  if (isObjectId(value)) return new Types.ObjectId(value.toHexString());
  return typeof value === 'string' && OBJECT_ID_HEX.test(value)
    ? new Types.ObjectId(value.toLowerCase())
    : null;
}

/**
 * The stored pointer. Absent and null are "not merged"; an ObjectId or its
 * hex string form is "merged"; every other value (a blank, a name, a number,
 * an object, a list) is malformed and must be refused, not ignored.
 */
export function readMergedPointer(value: unknown): MergedPointer {
  if (value === undefined || value === null) return { state: 'none' };
  const into = storedObjectId(value);
  return into ? { state: 'merged', into } : { state: 'malformed' };
}

function hexOf(id: unknown): string {
  const parsed = storedObjectId(id);
  return parsed ? parsed.toHexString() : String(id);
}

/**
 * The account a loaded row ends on: the row itself when it was never merged
 * (no read at all), otherwise the last account of its chain, read through
 * `load`. `hops` is how many merges were followed.
 */
export async function followMergedAccount<T extends MergeLinkRow>(
  start: T,
  load: MergeLinkLoader<T>,
  maxHops: number = MERGE_CHAIN_MAX_HOPS,
): Promise<{ account: T; hops: number }> {
  let current = start;
  const seen = new Set<string>([hexOf(start._id)]);
  for (let hops = 0; ; hops += 1) {
    const pointer = readMergedPointer(current.merged_into_user_id);
    if (pointer.state === 'none') return { account: current, hops };
    const at = hexOf(current._id);
    if (pointer.state === 'malformed') {
      throw new MergedAccountUnresolvedError('malformed', at);
    }
    const next = pointer.into.toHexString();
    if (seen.has(next)) throw new MergedAccountUnresolvedError('cycle', at);
    if (hops >= maxHops) throw new MergedAccountUnresolvedError('too_deep', at);
    const row = await load(pointer.into);
    if (!row) throw new MergedAccountUnresolvedError('missing', at);
    seen.add(next);
    current = row;
  }
}

/**
 * The id an account id ends on. An id with no account behind it comes back
 * unchanged: there is no pointer to follow, and the caller's own rules for an
 * unknown account apply. A value that is not an id throws (malformed).
 */
export async function resolveMergedUserId(
  id: unknown,
  load: MergeLinkLoader<MergeLinkRow>,
): Promise<Types.ObjectId> {
  const start = storedObjectId(id);
  if (!start) throw new MergedAccountUnresolvedError('malformed', String(id));
  const row = await load(start);
  if (!row) return start;
  const { account, hops } = await followMergedAccount(row, load);
  // Never merged: the id asked for, exactly, whatever the row read back.
  if (hops === 0) return start;
  const kept = storedObjectId(account._id);
  if (!kept) {
    throw new MergedAccountUnresolvedError('malformed', String(account._id));
  }
  return kept;
}

/**
 * Accounts merged straight into any of `ids`, in both stored forms.
 * `merged_into_user_id` is a real ObjectId path, so Mongoose casts a hex
 * string in a plain filter to an ObjectId and would never match a pointer
 * stored as a string (#2867). `$expr` is not cast, so its branch does.
 */
export function mergedIntoAnyFilter(ids: readonly Types.ObjectId[]) {
  return {
    $or: [
      { merged_into_user_id: { $in: [...ids] } },
      {
        $expr: {
          $in: ['$merged_into_user_id', ids.map((id) => id.toHexString())],
        },
      },
    ],
  };
}
