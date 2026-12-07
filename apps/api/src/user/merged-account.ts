import { Types, type ClientSession, type Model } from 'mongoose';
import type { User } from './schemas/user.schema';
import {
  createMongoMergeLinkStore,
  type MergeLinkStore,
} from './merged-account.mongo.adapter';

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
  userModelOrStore: Pick<Model<User>, 'findById'> | MergeLinkStore,
  session?: ClientSession | null,
): MergeLinkLoader<MergeLinkRow> {
  const candidate = userModelOrStore as Partial<MergeLinkStore>;
  const store =
    typeof candidate.findMergeLinkById === 'function'
      ? (candidate as MergeLinkStore)
      : createMongoMergeLinkStore(
          userModelOrStore as Pick<Model<User>, 'findById'>,
        );
  return (id) => store.findMergeLinkById(id, session);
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

/** The fields a walk of a kept account's closed accounts reads, raw. */
export const MERGED_LIST_PROJECTION = {
  _id: 1,
  merged_into_user_id: 1,
  merged_account_ids: 1,
  deletion_requested_at: 1,
  anonymized_at: 1,
} as const;

/** A row that walk reads: its pointer, its own list, its deletion state. */
export type MergedListRow = MergeLinkRow & {
  merged_account_ids?: unknown;
  deletion_requested_at?: unknown;
  anonymized_at?: unknown;
};

/**
 * #4336 review round 2 (MR2-1): the live (not erased) closed accounts merged
 * into `kept`, straight or along a chain, found by `_id` ONLY.
 *
 * Nothing searches for "who points at the kept account": `merged_into_user_id`
 * has no index, so that search read the whole `users` collection on every
 * member's deletion cancel. Instead each kept account lists the accounts
 * merged straight into it (`users.merged_account_ids`, written by the merge
 * transaction), and the walk reads those rows by `_id`. Until a merge writes
 * a list, every walk ends at once, with no read at all.
 *
 * A listed row counts only when its own raw pointer names the account that
 * lists it (`onMismatch` hears about any other). An erased row is not
 * returned, but the walk goes on through its own list, so an account merged
 * into it is still found. Walks at most {@link MERGE_CHAIN_MAX_HOPS} levels.
 * `readByIds` must read raw rows (`lean`).
 */
export async function closedAccountsOf(
  kept: { _id: unknown; merged_account_ids?: unknown },
  readByIds: (ids: Types.ObjectId[]) => Promise<MergedListRow[]>,
  onMismatch?: (listedId: string, listedBy: string) => void,
  /** Also return erased rows (a fence over past awards counts them). */
  options: { includeErased?: boolean } = {},
): Promise<MergedListRow[]> {
  const keptId = storedObjectId(kept._id);
  if (!keptId) return [];
  const found: MergedListRow[] = [];
  const seen = new Set<string>([keptId.toHexString()]);
  let frontier: { id: Types.ObjectId; listed: unknown }[] = [
    { id: keptId, listed: kept.merged_account_ids },
  ];
  for (
    let hop = 0;
    frontier.length > 0 && hop < MERGE_CHAIN_MAX_HOPS;
    hop += 1
  ) {
    const listedBy = new Map<string, Types.ObjectId>();
    for (const parent of frontier) {
      const listed = Array.isArray(parent.listed) ? parent.listed : [];
      for (const value of listed) {
        const id = storedObjectId(value);
        if (!id || seen.has(id.toHexString())) continue;
        seen.add(id.toHexString());
        listedBy.set(id.toHexString(), parent.id);
      }
    }
    if (listedBy.size === 0) break;
    const rows = await readByIds(
      [...listedBy.keys()].map((hex) => new Types.ObjectId(hex)),
    );
    frontier = [];
    for (const row of rows) {
      const id = storedObjectId(row._id);
      const parent = id ? listedBy.get(id.toHexString()) : undefined;
      if (!id || !parent) continue;
      const pointer = readMergedPointer(row.merged_into_user_id);
      if (pointer.state !== 'merged' || !pointer.into.equals(parent)) {
        onMismatch?.(id.toHexString(), parent.toHexString());
        continue;
      }
      if (!row.anonymized_at || options.includeErased) found.push(row);
      frontier.push({ id, listed: row.merged_account_ids });
    }
  }
  return found;
}

/** The fields a merge-family read projects: the pointer and the list. */
export const MERGE_FAMILY_LINK_PROJECTION = {
  _id: 1,
  merged_into_user_id: 1,
  merged_account_ids: 1,
} as const;

/**
 * #4336 slice B2 review M2: an account and every account merged into it
 * (straight or along a chain, erased ones included), the account first. A
 * "once per friend" fence asks this family, not the one id an award names:
 * after a merge the person behind the closed accounts is the kept account,
 * and what they were paid as a closed account was paid to them. An account
 * that lists nothing is its own family, with no read.
 */
export async function mergeFamilyIds(
  row: { _id: unknown; merged_account_ids?: unknown },
  readByIds: (ids: Types.ObjectId[]) => Promise<MergedListRow[]>,
): Promise<Types.ObjectId[]> {
  const own = storedObjectId(row._id);
  if (!own) return [];
  if (!Array.isArray(row.merged_account_ids)) return [own];
  if (row.merged_account_ids.length === 0) return [own];
  const closed = await closedAccountsOf(row, readByIds, undefined, {
    includeErased: true,
  });
  return [
    own,
    ...closed
      .map((closedRow) => storedObjectId(closedRow._id))
      .filter((id): id is Types.ObjectId => id !== null),
  ];
}
