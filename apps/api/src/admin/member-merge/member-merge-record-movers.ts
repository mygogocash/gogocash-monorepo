import type { AnyBulkWriteOperation, Document, Filter } from 'mongodb';
import type { ClientSession, Collection } from 'mongoose';
import mongoose, { Types } from 'mongoose';

import {
  ADMIN_V2_GOGOPASS_WAIVERS_PER_MONTH,
  cutMoneyToMinor,
} from '@gogocash/contracts';

import { buildMissionOrderDedupeKey } from 'src/offer/mission-order.contract';
import { conversionLifecyclePayloadHash } from 'src/quest-task-engine/conversion-lifecycle.service';
import { legacySocialPayoutKey } from 'src/tasks/legacy-reward-identity';
import {
  MERGE_LINK_PROJECTION,
  MergedAccountUnresolvedError,
  resolveMergedUserId,
  type MergeLinkRow,
} from 'src/user/merged-account';
import { inviterChainReaches, referredByReader } from 'src/user/referral-chain';
import {
  affSub1ForUserId,
  mergedConversionAttribution,
} from 'src/withdraw/conversion-user-id.util';
import { GOGOPASS_WITHDRAW_FEE_BENEFIT_KEY } from 'src/withdraw/schemas/gogopass-benefit-redemption.schema';
import { isUnsentReservedWithdrawStatus } from 'src/withdraw/withdraw-status';
import { bangkokRewardPeriods } from '../rewards/rewards-summary';
import type {
  MemberMergeAfterCommitContext,
  MemberMergeMoveContext,
  MemberMergeMover,
} from './member-merge-movers';

/**
 * #4336 slice B2: the movers for the inventory's `move:B2` rows
 * (`member-merge-collection-inventory.ts`): the member's money and records.
 * Each runs inside the merge transaction, after both accounts are locked and
 * every block was re-checked, and writes only through `context.session`.
 *
 * Rules every mover keeps:
 * - Both stored id forms are moved (#2867): a row whose `user_id` is an
 *   ObjectId gets the kept ObjectId, and a row that stores the 24-hex string
 *   gets the kept hex string. The form is kept as it was, so every read that
 *   saw the row for the closed account sees it the same way for the kept
 *   one, and no balance read starts or stops counting a row because of the
 *   merge.
 * - The native collection is used, never a Mongoose query: Mongoose casts a
 *   hex string on an ObjectId path, so a filter naming both forms would match
 *   the ObjectId form only and leave the string rows behind.
 * - Nothing is paid, refunded, re-priced or re-dated: only owner fields move
 *   (and the keys derived from the owner, recomputed for the kept account).
 * - A row the kept account already has an equal of (the same bank account,
 *   the same GoGoPass fee-waiver slot, the same claimed social reward or
 *   missing-order claim) stays on the closed account as history: moving it
 *   would break a unique key or count one thing twice.
 * - A write that matches fewer rows than were read aborts the whole merge.
 */

/** The collections the movers write, as the Mongoose models that own them. */
export type MemberMergeMoverModels = Readonly<{
  users: { readonly collection: Collection };
  conversions: { readonly collection: Collection };
  withdraws: { readonly collection: Collection };
  withdrawMethods: { readonly collection: Collection };
  walletAdjustments: { readonly collection: Collection };
  payoutRecords: { readonly collection: Collection };
  points: { readonly collection: Collection };
  socialRewards: { readonly collection: Collection };
  missionOrders: { readonly collection: Collection };
  gogopassBenefitRedemptions: { readonly collection: Collection };
  withdrawFeeCouponRedemptions: { readonly collection: Collection };
  pushDevices: { readonly collection: Collection };
}>;

/** A raw stored row: the fields the movers read, and whatever else it holds. */
type Row = {
  _id: unknown;
  user_id?: unknown;
  aff_sub1?: unknown;
  merged_from_user_id?: unknown;
  type?: unknown;
  point?: unknown;
  [key: string]: unknown;
};

/**
 * #4336 slice B2, privacy review M-P1: what a merge moved and left, so a
 * wrong merge can be contained, told to the person it exposed, and repaired.
 * Each mover reports, per collection, the ids of the rows it moved and the
 * number of rows it deliberately left on the closed account. The counts go
 * to `audit` (the record and the activity entry); the ids to the record's
 * `moved_ids`. Ids only, never a value: no account number, name, amount or
 * note is copied.
 *
 * Bound: at most `MEMBER_MERGE_MOVED_IDS_CAP` ids a collection, in the order
 * the mover read them. Past it the count in `audit.moved` stays exact, the
 * collection is listed in `moved_ids_truncated`, and the ids past the cap are
 * not listed: conversions still carry their `merged_from_user_id` pin, and
 * the other collections that can grow that far (points, friends) are rows
 * whose owner field now names the kept account. A record of 12 lists at the
 * cap stays near 2 MB, well under MongoDB's 16 MB document limit.
 */
export const MEMBER_MERGE_MOVED_IDS_CAP = 5_000;

export const MEMBER_MERGE_TRAIL_COLLECTIONS = [
  'conversions',
  'withdraws',
  'walletadjustments',
  'payout_records',
  'mycashback_links',
  'withdrawmethods',
  'gogopass_benefit_redemptions',
  'withdraw_fee_coupon_redemptions',
  'points',
  'socialrewards',
  'friends',
  'missionorders',
  'push_devices',
] as const;
export type MemberMergeTrailCollection =
  (typeof MEMBER_MERGE_TRAIL_COLLECTIONS)[number];

/**
 * The counts a merge keeps in `audit`, per collection: what moved, what was
 * left on the closed account, and what the merge deleted (push devices, as a
 * sign-out does; #4336 push-device review M-D1).
 */
export type MemberMergeAudit = {
  /** Moved conversions whose stored lifecycle hash could not be reproduced (L3). */
  conversionHashesLeft: number;
  moved: Record<MemberMergeTrailCollection, number>;
  left: Record<MemberMergeTrailCollection, number>;
  removed: Record<MemberMergeTrailCollection, number>;
};

export class MemberMergeTrail {
  conversionHashesLeft = 0;
  private readonly movedCounts = new Map<MemberMergeTrailCollection, number>();
  private readonly leftCounts = new Map<MemberMergeTrailCollection, number>();
  private readonly idLists = new Map<MemberMergeTrailCollection, string[]>();
  private readonly removedCounts = new Map<
    MemberMergeTrailCollection,
    number
  >();
  private readonly removedLists = new Map<
    MemberMergeTrailCollection,
    string[]
  >();
  private readonly cut = new Set<MemberMergeTrailCollection>();

  /** Rows of `collection` that moved, by id (an ObjectId or a stored string). */
  moved(collection: MemberMergeTrailCollection, ids: readonly unknown[]): void {
    this.record(this.movedCounts, this.idLists, collection, ids);
  }

  /** Rows of `collection` the merge deleted from the closed account, by id. */
  removed(
    collection: MemberMergeTrailCollection,
    ids: readonly unknown[],
  ): void {
    this.record(this.removedCounts, this.removedLists, collection, ids);
  }

  private record(
    counts: Map<MemberMergeTrailCollection, number>,
    lists: Map<MemberMergeTrailCollection, string[]>,
    collection: MemberMergeTrailCollection,
    ids: readonly unknown[],
  ): void {
    counts.set(collection, (counts.get(collection) ?? 0) + ids.length);
    const list = lists.get(collection) ?? [];
    for (const id of ids) {
      if (list.length >= MEMBER_MERGE_MOVED_IDS_CAP) {
        this.cut.add(collection);
        break;
      }
      list.push(String(id));
    }
    lists.set(collection, list);
  }

  /** Rows of `collection` deliberately left on the closed account. */
  left(collection: MemberMergeTrailCollection, count: number): void {
    this.leftCounts.set(
      collection,
      (this.leftCounts.get(collection) ?? 0) + count,
    );
  }

  audit(): MemberMergeAudit {
    const counts = (source: Map<MemberMergeTrailCollection, number>) =>
      Object.fromEntries(
        MEMBER_MERGE_TRAIL_COLLECTIONS.map((name) => [
          name,
          source.get(name) ?? 0,
        ]),
      ) as Record<MemberMergeTrailCollection, number>;
    return {
      conversionHashesLeft: this.conversionHashesLeft,
      moved: counts(this.movedCounts),
      left: counts(this.leftCounts),
      removed: counts(this.removedCounts),
    };
  }

  movedIds(): Record<MemberMergeTrailCollection, string[]> {
    return Object.fromEntries(
      MEMBER_MERGE_TRAIL_COLLECTIONS.map((name) => [
        name,
        [...(this.idLists.get(name) ?? [])],
      ]),
    ) as Record<MemberMergeTrailCollection, string[]>;
  }

  /** The ids of the rows the merge deleted, per collection that deleted any. */
  removedIds(): Partial<Record<MemberMergeTrailCollection, string[]>> {
    return Object.fromEntries(
      [...this.removedLists.entries()].map(([name, ids]) => [name, [...ids]]),
    ) as Partial<Record<MemberMergeTrailCollection, string[]>>;
  }

  truncated(): MemberMergeTrailCollection[] {
    return MEMBER_MERGE_TRAIL_COLLECTIONS.filter((name) => this.cut.has(name));
  }
}

/** What one pass after the commit moved: ids per collection, and how many it found. */
export type MemberMergeLatePass = {
  /** Rows the read found to move; a pass that finds none is clean. */
  found: number;
  moved: Partial<Record<MemberMergeTrailCollection, string[]>>;
};

function modelsOf(
  context: Pick<MemberMergeMoveContext, 'models'>,
): MemberMergeMoverModels {
  if (!context.models) {
    throw new Error('member merge: the movers need their collections');
  }
  return context.models;
}

/**
 * The collections an `afterCommit` writes: the scheduled sweep has only
 * these. #5862 X2: `walletAdjustments` too, for the take-back and restore
 * lines a lockless writer can still put on the closed account.
 */
export type MemberMergeAfterCommitModels = Pick<
  MemberMergeMoverModels,
  'users' | 'conversions' | 'walletAdjustments'
>;

function afterCommitModelsOf(
  context: Pick<MemberMergeAfterCommitContext, 'models'>,
): MemberMergeAfterCommitModels {
  if (!context.models) {
    throw new Error('member merge: the late sweep needs its collections');
  }
  return context.models;
}

/** Both stored forms of an id: the ObjectId and its 24-hex string. */
function memberMergeStoredForms(id: Types.ObjectId): [Types.ObjectId, string] {
  return [id, id.toHexString()];
}

/** The kept id in the form the row stored the closed id in. */
export function memberMergeKeptValueFor(
  stored: unknown,
  keptId: Types.ObjectId,
): Types.ObjectId | string {
  return typeof stored === 'string' ? keptId.toHexString() : keptId;
}

/** An E11000 inside a mover: a key both accounts hold. Aborts the merge (500). */
function rethrowDuplicate(collection: string, error: unknown): never {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === 11000 || code === 11001) {
    throw new Error(
      `member merge: ${collection} holds a unique key on both accounts; nothing was moved`,
    );
  }
  throw error;
}

/**
 * Re-points `field` from the closed id to the kept id, one stored form at a
 * time so each keeps its form. Returns the ids of the rows it moved (read in
 * the transaction, then moved by id); throws when the write moved fewer.
 */
async function moveOwnerField(
  collection: Collection,
  name: string,
  field: string,
  context: MemberMergeMoveContext,
  extra: Filter<Document> = {},
): Promise<unknown[]> {
  const [closedOid, closedHex] = memberMergeStoredForms(context.closedId);
  const moved: unknown[] = [];
  try {
    for (const [from, to] of [
      [closedOid, context.keptId],
      [closedHex, context.keptId.toHexString()],
    ] as const) {
      const filter = { ...extra, [field]: from };
      const ids = (
        await findRows(collection, filter, context.session, { _id: 1 })
      ).map((row) => row._id);
      if (ids.length === 0) continue;
      const result = await collection.updateMany(
        { ...filter, _id: mongoose.trusted({ $in: ids as never[] }) },
        { $set: { [field]: to } },
        { session: context.session },
      );
      if (result.modifiedCount !== ids.length) {
        throw new Error(`member merge: ${name} rows did not all move`);
      }
      moved.push(...ids);
    }
  } catch (error) {
    rethrowDuplicate(name, error);
  }
  return moved;
}

async function findRows(
  collection: Collection,
  filter: Filter<Document>,
  session: ClientSession,
  projection?: Document,
): Promise<Row[]> {
  return (await collection
    .find(filter, { session, ...(projection ? { projection } : {}) })
    .toArray()) as Row[];
}

async function writeOps(
  collection: Collection,
  name: string,
  ops: AnyBulkWriteOperation<Document>[],
  session: ClientSession | undefined,
  mustMatchAll: boolean,
): Promise<number> {
  if (ops.length === 0) return 0;
  try {
    const result = await collection.bulkWrite(ops, {
      ...(session ? { session } : {}),
      ordered: true,
    });
    if (mustMatchAll && result.matchedCount !== ops.length) {
      throw new Error(`member merge: ${name} rows changed during the move`);
    }
    return result.modifiedCount;
  } catch (error) {
    return rethrowDuplicate(name, error);
  }
}

/** The row ids a list of `updateOne` operations names, in order. */
function opIds(ops: readonly AnyBulkWriteOperation<Document>[]): unknown[] {
  return ops.map(
    (op) =>
      (op as { updateOne: { filter: Filter<Document> } }).updateOne.filter._id,
  );
}

/* ---------- Conversions ---------- */

/** Rows that count for an account: `user_id` in either form, or the legacy tag. */
function memberMergeConversionScope(id: Types.ObjectId): Filter<Document> {
  return {
    $or: [
      { user_id: mongoose.trusted({ $in: memberMergeStoredForms(id) }) },
      { aff_sub1: affSub1ForUserId(id) },
    ],
  };
}

/**
 * A filter that matches the row only while it is as read: its owner fields,
 * and its lifecycle version and hash (#4336 slice B2 review L1). After the
 * commit the sweep runs outside any transaction; a lifecycle transition
 * between its read and its write would otherwise be overwritten with a hash
 * computed from the old row. A row that changed is left for the next pass.
 */
export function memberMergeConversionUnchanged(row: Row): Filter<Document> {
  const exact = (value: unknown) =>
    value === undefined ? mongoose.trusted({ $exists: false }) : value;
  return {
    _id: row._id,
    user_id: exact(row.user_id),
    aff_sub1: exact(row.aff_sub1),
    lifecycle_transition_version: exact(row.lifecycle_transition_version),
    lifecycle_payload_hash: exact(row.lifecycle_payload_hash),
  };
}

export type MemberMergeConversionPatch = {
  set: Record<string, unknown>;
  /** The stored lifecycle hash could not be reproduced, so it was left. */
  hashLeft: boolean;
};

/**
 * What moving one conversion writes (#5196 contract items 2 and 6): the
 * owner through `mergedConversionAttribution` (both owner fields and the
 * `merged_from_user_id` pin the referral bonus reads), with `user_id` kept in
 * its stored form, and a `lifecycle_payload_hash` recomputed for the kept
 * owner so a re-pull of the moved order reads as a duplicate, not a new
 * transition or a quarantine (review L-e). The hash is recomputed only when
 * the stored one is reproduced from the row as it is; otherwise it is left
 * (it already disagreed with the row before the merge).
 */
export function memberMergeConversionPatch(
  row: Row,
  closedId: Types.ObjectId,
  keptId: Types.ObjectId,
): MemberMergeConversionPatch {
  const attribution: Record<string, unknown> = {
    ...mergedConversionAttribution(row, closedId, keptId),
  };
  if (attribution.user_id !== undefined) {
    attribution.user_id = memberMergeKeptValueFor(row.user_id, keptId);
  }
  const stored = row.lifecycle_payload_hash;
  if (typeof stored !== 'string' || Object.keys(attribution).length === 0) {
    return { set: attribution, hashLeft: false };
  }
  if (conversionLifecyclePayloadHash(row) !== stored) {
    return { set: attribution, hashLeft: true };
  }
  return {
    set: {
      ...attribution,
      lifecycle_payload_hash: conversionLifecyclePayloadHash({
        ...row,
        ...attribution,
      }),
    },
    hashLeft: false,
  };
}

/**
 * Moves every conversion that counts for the closed account. `found` is how
 * many rows the read found (a pass that finds none is a clean pass);
 * `movedIds` the rows it moved; `hashesLeft` how many kept a stored
 * lifecycle hash it could not reproduce.
 */
async function moveConversions(
  collection: Collection,
  closedId: Types.ObjectId,
  keptId: Types.ObjectId,
  session: ClientSession | undefined,
): Promise<{ found: number; movedIds: unknown[]; hashesLeft: number }> {
  const rows = (await collection
    .find(memberMergeConversionScope(closedId), session ? { session } : {})
    .toArray()) as Row[];
  const ops: AnyBulkWriteOperation<Document>[] = [];
  let hashesLeft = 0;
  for (const row of rows) {
    const { set, hashLeft } = memberMergeConversionPatch(row, closedId, keptId);
    if (hashLeft) hashesLeft += 1;
    if (Object.keys(set).length === 0) {
      // In the closed account's scope but owned by neither field: cannot be.
      throw new Error(
        'member merge: a conversion of the closed account has no owner to move',
      );
    }
    ops.push({
      updateOne: {
        filter: memberMergeConversionUnchanged(row),
        update: mongoose.trusted({ $set: set }),
      },
    });
  }
  if (session) {
    // Inside the merge every row must match, or the merge aborts.
    await writeOps(collection, 'conversions', ops, session, true);
    return {
      found: rows.length,
      movedIds: rows.map((row) => row._id),
      hashesLeft,
    };
  }
  // After the commit, one row at a time, so the trail lists exactly the rows
  // that moved; a row another writer changed meanwhile is left for the next
  // pass.
  const movedIds: unknown[] = [];
  for (const op of ops) {
    const { filter, update } = (
      op as { updateOne: { filter: Filter<Document>; update: Document } }
    ).updateOne;
    try {
      const result = await collection.updateOne(filter, update);
      if (result.matchedCount === 1) movedIds.push(filter._id);
    } catch (error) {
      rethrowDuplicate('conversions', error);
    }
  }
  return { found: rows.length, movedIds, hashesLeft };
}

/* ---------- The ledger check (spec AC 6) ---------- */

type LedgerSide = 'closed' | 'kept' | 'both';
type LedgerLine = { rows: number; minor: number };
/** `<collection>|<currency>|<form>` to its rows and cut total, per side. */
export type MemberMergeLedger = Record<string, LedgerLine>;

/**
 * How a row stores its owner: the 24-hex string, or not (an ObjectId, or
 * only the legacy tag, which the move completes with the kept ObjectId as
 * `mergedConversionAttribution` does). A move that changed a row's form
 * would change which balance reads count it.
 */
function ownerForm(row: Row, field: string): string {
  return typeof row[field] === 'string' ? 'string' : 'objectId';
}

function sideOf(
  row: Row,
  field: string,
  keptId: Types.ObjectId,
  closedId: Types.ObjectId,
): LedgerSide | null {
  const owner = row[field];
  const hex =
    owner === undefined || owner === null
      ? ''
      : String(owner).trim().toLowerCase();
  const tagged =
    field === 'user_id' && typeof row.aff_sub1 === 'string'
      ? row.aff_sub1.trim()
      : '';
  const kept =
    hex === keptId.toHexString() || tagged === affSub1ForUserId(keptId);
  const closed =
    hex === closedId.toHexString() || tagged === affSub1ForUserId(closedId);
  if (kept && closed) return 'both';
  if (kept) return 'kept';
  if (closed) return 'closed';
  return null;
}

function amountMinor(value: unknown): number {
  if (value === undefined || value === null) return 0;
  const parsed =
    typeof value === 'object' && 'toString' in value
      ? Number(String(value))
      : Number(value);
  return Number.isFinite(parsed) ? cutMoneyToMinor(parsed) : 0;
}

type LedgerSource = {
  name: string;
  collection: Collection;
  projection: Document;
  filter: (id: Types.ObjectId) => Filter<Document>;
  amount: (row: Row) => number;
  currency: (row: Row) => string;
};

function currencyOf(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim()
    ? value.trim().toUpperCase()
    : fallback;
}

function ledgerSources(models: MemberMergeMoverModels): LedgerSource[] {
  const byUserId = (id: Types.ObjectId) => ({
    user_id: mongoose.trusted({ $in: memberMergeStoredForms(id) }),
  });
  return [
    {
      name: 'conversions',
      collection: models.conversions.collection,
      projection: { user_id: 1, aff_sub1: 1, payout: 1, currency: 1 },
      filter: memberMergeConversionScope,
      amount: (row) => amountMinor(row.payout),
      currency: (row) => currencyOf(row.currency, 'THB'),
    },
    {
      name: 'withdraws',
      collection: models.withdraws.collection,
      projection: { user_id: 1, amount_total: 1, currency: 1 },
      filter: byUserId,
      amount: (row) => amountMinor(row.amount_total),
      currency: (row) => currencyOf(row.currency, 'THB'),
    },
    {
      name: 'walletadjustments',
      collection: models.walletAdjustments.collection,
      projection: { user_id: 1, type: 1, amount: 1, currency: 1 },
      filter: byUserId,
      amount: (row) =>
        row.type === 'debit'
          ? -amountMinor(row.amount)
          : amountMinor(row.amount),
      currency: (row) => currencyOf(row.currency, 'THB'),
    },
    {
      name: 'payout_records',
      collection: models.payoutRecords.collection,
      projection: { user_id: 1, amount: 1, currency: 1 },
      filter: byUserId,
      amount: (row) => amountMinor(row.amount),
      currency: (row) => currencyOf(row.currency, 'THB'),
    },
  ];
}

/**
 * Rows and cut totals, per collection, currency and stored owner form, for
 * each account, read inside the transaction. Every money row of either
 * account counts once (a row that names both, an anomaly, counts as `both`).
 */
async function memberMergeLedger(
  models: MemberMergeMoverModels,
  context: Pick<MemberMergeMoveContext, 'session' | 'keptId' | 'closedId'>,
): Promise<Record<LedgerSide, MemberMergeLedger>> {
  const sides: Record<LedgerSide, MemberMergeLedger> = {
    closed: {},
    kept: {},
    both: {},
  };
  for (const source of ledgerSources(models)) {
    const rows = await findRows(
      source.collection,
      { $or: [source.filter(context.keptId), source.filter(context.closedId)] },
      context.session,
      source.projection,
    );
    for (const row of rows) {
      const side = sideOf(row, 'user_id', context.keptId, context.closedId);
      if (!side) continue;
      const key = `${source.name}|${source.currency(row)}|${ownerForm(row, 'user_id')}`;
      const line = (sides[side][key] ??= { rows: 0, minor: 0 });
      line.rows += 1;
      line.minor += source.amount(row);
    }
  }
  return sides;
}

function addLedgers(...ledgers: MemberMergeLedger[]): MemberMergeLedger {
  const total: MemberMergeLedger = {};
  for (const ledger of ledgers) {
    for (const [key, line] of Object.entries(ledger)) {
      const sum = (total[key] ??= { rows: 0, minor: 0 });
      sum.rows += line.rows;
      sum.minor += line.minor;
    }
  }
  return total;
}

function sameLedger(a: MemberMergeLedger, b: MemberMergeLedger): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) {
    const left = a[key] ?? { rows: 0, minor: 0 };
    const right = b[key] ?? { rows: 0, minor: 0 };
    if (left.rows !== right.rows || left.minor !== right.minor) return false;
  }
  return true;
}

/**
 * The reconciliation (spec AC 6): per collection, currency and owner form,
 * what both accounts held before is what the kept account holds after, and
 * the closed account holds no money row. Anything else names what differs.
 */
export function memberMergeLedgerMismatch(
  before: Record<LedgerSide, MemberMergeLedger>,
  after: Record<LedgerSide, MemberMergeLedger>,
): string | null {
  const closedLeft = Object.entries(after.closed).filter(
    ([, line]) => line.rows !== 0,
  );
  if (closedLeft.length > 0) {
    return `the closed account still holds ${closedLeft.map(([key]) => key).join(', ')}`;
  }
  if (Object.values(after.both).some((line) => line.rows !== 0)) {
    return 'a money row names both accounts after the move';
  }
  const held = addLedgers(before.closed, before.kept, before.both);
  if (!sameLedger(held, after.kept)) {
    return 'the kept account does not hold what both accounts held';
  }
  return null;
}

/* ---------- 1. Money: conversions, withdrawals, adjustments, payout records ---------- */

/**
 * The money rows of the balance (spec AC 6 to 8) and the MyCashback links,
 * checked by the ledger before and after: a mismatch aborts the merge.
 * - Conversions: every row of the closed account, `aff_sub1`-only rows,
 *   string ids and minted bonus rows included, with their own dates and
 *   statuses (AC 7).
 * - Withdrawals: every row, status and bank details unchanged, so a pending
 *   one stays pending in Withdraw requests, now under the kept account
 *   (AC 8). Two unfinished withdrawals never meet: `withdrawal_in_progress`
 *   blocks that merge first.
 * - Wallet adjustments (Add extra cashback, rewards, take-backs, #3114
 *   compensations) and payout records: every row.
 * - MyCashback links (`users.mycashback_linked_ids`, the only thing that
 *   authorises a MyCashback balance, #810): the closed account's links move
 *   to the kept account, so that balance follows them and is never stranded
 *   on an account nobody can sign in to. Removed from the closed account
 *   first, then added: one MyCashback account is linked to one user
 *   (`uniq_user_mycashback_linked_id`).
 */
const ledgerMover: MemberMergeMover = {
  fields: [
    'withdraw/schemas/conversion.schema.ts::Conversion.user_id',
    'withdraw/schemas/withdraw.schema.ts::Withdraw.user_id',
    'admin/wallets/schemas/wallet-adjustment.schema.ts::WalletAdjustment.user_id',
    'withdraw/schemas/payout-record.schema.ts::PayoutRecord.user_id',
  ],
  async move(context) {
    const models = modelsOf(context);
    const before = await memberMergeLedger(models, context);

    const trail = context.trail;
    const {
      found: conversions,
      movedIds: conversionIds,
      hashesLeft,
    } = await moveConversions(
      models.conversions.collection,
      context.closedId,
      context.keptId,
      context.session,
    );
    // #4336 slice B2 review L3: in the audit entry, not the 201 answer.
    if (trail) trail.conversionHashesLeft = hashesLeft;
    trail?.moved('conversions', conversionIds);
    const withdrawRows = await findRows(
      models.withdraws.collection,
      {
        user_id: mongoose.trusted({
          $in: memberMergeStoredForms(context.closedId),
        }),
      },
      context.session,
      { _id: 1, status: 1 },
    );
    const withdrawIds = await moveOwnerField(
      models.withdraws.collection,
      'withdraws',
      'user_id',
      context,
    );
    const withdrawals = withdrawIds.length;
    if (withdrawals !== withdrawRows.length) {
      throw new Error('member merge: withdraws rows did not all move');
    }
    trail?.moved('withdraws', withdrawIds);
    trail?.moved(
      'walletadjustments',
      await moveOwnerField(
        models.walletAdjustments.collection,
        'walletadjustments',
        'user_id',
        context,
      ),
    );
    trail?.moved(
      'payout_records',
      await moveOwnerField(
        models.payoutRecords.collection,
        'payout_records',
        'user_id',
        context,
      ),
    );
    trail?.moved(
      'mycashback_links',
      await moveMyCashbackLinks(models.users.collection, context),
    );

    const after = await memberMergeLedger(models, context);
    const mismatch = memberMergeLedgerMismatch(before, after);
    if (mismatch) {
      throw new Error(`member merge: ledger check failed: ${mismatch}`);
    }
    return {
      conversions,
      withdrawals,
      pendingWithdrawals: withdrawRows.filter((row) =>
        isUnsentReservedWithdrawStatus(row.status),
      ).length,
    };
  },
  /**
   * #5196 review money L1: ingest writes conversions without the member
   * lock, so one written for the closed account while the merge ran (it read
   * no pointer yet) is not in the merge's snapshot. #5862 X2: so can a
   * take-back or restore line (`moveLateWalletAdjustments`). After the
   * commit every new write forwards to the kept account, so moving what
   * still counts for the closed account converges. Each row is moved only
   * while it is as read (`memberMergeConversionUnchanged`); one changed
   * meanwhile is left for the next pass. It runs right after the commit and then from the
   * scheduled late sweep (`member-merge-late-sweep.ts`), which the merge
   * record's `late_sweep_due` marker drives until a pass finds nothing: a
   * row left on the closed account is money the member cannot reach, and a
   * re-pull of it is forwarded to the kept account and quarantined as an
   * attribution conflict, so nothing else would ever move it.
   *
   * The rows go to the end of the kept account's chain: a sweep that comes
   * after the kept account was itself merged must not put money on an
   * account nobody can sign in to. A chain that cannot be followed throws,
   * so the late sweep keeps the marker and alerts.
   *
   * Privacy review L-P3: the record alone is not enough. Before it moves
   * anything, the pass checks that the closed account itself still points
   * into the kept account's chain (both chains end on the same account). A
   * repair that cleared or re-pointed the closed account, or a record no
   * merge wrote, moves nothing: the pass throws, so the marker stays and the
   * alert fires.
   */
  async afterCommit(context) {
    const models = afterCommitModelsOf(context);
    const users = models.users.collection;
    const load = async (id: Types.ObjectId) =>
      (await users.findOne(
        { _id: id },
        { projection: MERGE_LINK_PROJECTION },
      )) as MergeLinkRow | null;
    let target: Types.ObjectId;
    let closedEnd: Types.ObjectId;
    try {
      target = await resolveMergedUserId(context.keptId, load);
      closedEnd = await resolveMergedUserId(context.closedId, load);
    } catch (error) {
      if (error instanceof MergedAccountUnresolvedError) {
        throw new Error('member merge: a merge chain cannot be followed');
      }
      throw error;
    }
    if (closedEnd.equals(context.closedId) || !closedEnd.equals(target)) {
      throw new Error(
        'member merge: the closed account no longer points into the kept account',
      );
    }
    const { found, movedIds } = await moveConversions(
      models.conversions.collection,
      context.closedId,
      target,
      undefined,
    );
    const lines = await moveLateWalletAdjustments(
      models.walletAdjustments.collection,
      context.closedId,
      target,
    );
    return {
      found: found + lines.found,
      moved: {
        conversions: movedIds.map(String),
        walletadjustments: lines.movedIds.map(String),
      },
    };
  },
};

/**
 * #5862 X2: the wallet adjustments that still name the closed account after
 * the commit. Every locked writer (admin credits, rewards) is refused there
 * by NOT_MERGED, so these come from a writer that takes no member lock: a
 * partner take-back or restore line (#3107 D3-B) or a referral bonus
 * clawback line, written from an order read before the merge committed.
 * Left there, a debit the member owes or a credit owed to them sits where
 * nobody can sign in. Each row moves only while it still names the closed
 * account (in its stored form), one at a time, so the trail lists exactly
 * what moved. A key the target already holds (E11000) fails the pass: the
 * marker stays and the alert fires, never a second line.
 */
async function moveLateWalletAdjustments(
  collection: Collection,
  closedId: Types.ObjectId,
  target: Types.ObjectId,
): Promise<{ found: number; movedIds: unknown[] }> {
  const rows = (await collection
    .find(
      { user_id: mongoose.trusted({ $in: memberMergeStoredForms(closedId) }) },
      { projection: { _id: 1, user_id: 1 } },
    )
    .toArray()) as Row[];
  const movedIds: unknown[] = [];
  for (const row of rows) {
    try {
      const result = await collection.updateOne(
        { _id: row._id as Types.ObjectId, user_id: row.user_id },
        { $set: { user_id: memberMergeKeptValueFor(row.user_id, target) } },
      );
      if (result.matchedCount === 1) movedIds.push(row._id);
    } catch (error) {
      rethrowDuplicate('walletadjustments', error);
    }
  }
  return { found: rows.length, movedIds };
}

async function moveMyCashbackLinks(
  users: Collection,
  context: MemberMergeMoveContext,
): Promise<unknown[]> {
  const closed = (await users.findOne(
    { _id: context.closedId },
    { session: context.session, projection: { mycashback_linked_ids: 1 } },
  )) as { mycashback_linked_ids?: unknown } | null;
  const links = Array.isArray(closed?.mycashback_linked_ids)
    ? (closed.mycashback_linked_ids as unknown[])
    : [];
  if (links.length === 0) return [];
  try {
    // Same shape as the erasure purge's release: an empty list drops out of
    // the partial unique index.
    await users.updateOne(
      { _id: context.closedId },
      { $set: { mycashback_linked_ids: [] } },
      { session: context.session },
    );
    const added = await users.updateOne(
      { _id: context.keptId },
      {
        $addToSet: {
          mycashback_linked_ids: mongoose.trusted({ $each: links }),
        },
      },
      { session: context.session },
    );
    if (added.matchedCount !== 1) {
      throw new Error(
        'member merge: the kept account could not take the MyCashback links',
      );
    }
  } catch (error) {
    rethrowDuplicate('users.mycashback_linked_ids', error);
  }
  return links;
}

/* ---------- 2. Payout methods (AC 8) ---------- */

type MethodRow = Row & { account_no?: unknown; is_default?: unknown };

function accountKey(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export type MemberMergeMethodPlan = {
  /** Closed rows that move, with `is_default` to write when it changes. */
  move: { row: MethodRow; isDefault?: boolean }[];
  /** Closed rows that stay: the kept account already saves that account number. */
  left: MethodRow[];
};

/**
 * The kept account's default stays its default: a moved method is not a
 * default while the kept account has one (or a method moved before it took
 * that place). With no default on the kept account, the closed account's
 * default becomes it. A bank account both accounts saved is not copied
 * twice: the closed copy stays as history.
 */
export function memberMergeMethodPlan(
  kept: readonly MethodRow[],
  closed: readonly MethodRow[],
): MemberMergeMethodPlan {
  const accounts = new Set(
    kept.map((row) => accountKey(row.account_no)).filter(Boolean),
  );
  let hasDefault = kept.some((row) => row.is_default === true);
  const plan: MemberMergeMethodPlan = { move: [], left: [] };
  for (const row of closed) {
    const account = accountKey(row.account_no);
    if (account && accounts.has(account)) {
      plan.left.push(row);
      continue;
    }
    if (account) accounts.add(account);
    if (row.is_default === true && hasDefault) {
      plan.move.push({ row, isDefault: false });
    } else {
      if (row.is_default === true) hasDefault = true;
      plan.move.push({ row });
    }
  }
  return plan;
}

const payoutMethodMover: MemberMergeMover = {
  fields: ['withdraw/schemas/withdrawMethod.schema.ts::WithdrawMethod.user_id'],
  async move(context) {
    const collection = modelsOf(context).withdrawMethods.collection;
    const projection = { _id: 1, user_id: 1, account_no: 1, is_default: 1 };
    const kept = await findRows(
      collection,
      {
        user_id: mongoose.trusted({
          $in: memberMergeStoredForms(context.keptId),
        }),
      },
      context.session,
      projection,
    );
    const closed = await findRows(
      collection,
      {
        user_id: mongoose.trusted({
          $in: memberMergeStoredForms(context.closedId),
        }),
      },
      context.session,
      projection,
    );
    const plan = memberMergeMethodPlan(kept, closed);
    const ops: AnyBulkWriteOperation<Document>[] = plan.move.map(
      ({ row, isDefault }) => ({
        updateOne: {
          filter: { _id: row._id, user_id: row.user_id },
          update: mongoose.trusted({
            $set: {
              user_id: memberMergeKeptValueFor(row.user_id, context.keptId),
              ...(isDefault === undefined ? {} : { is_default: isDefault }),
            },
          }),
        },
      }),
    );
    await writeOps(collection, 'withdrawmethods', ops, context.session, true);
    context.trail?.moved('withdrawmethods', opIds(ops));
    context.trail?.left('withdrawmethods', plan.left.length);
    return { payoutMethods: plan.move.length };
  },
};

/* ---------- 3. Records tied to withdrawals ---------- */

function slotKey(row: Row): string {
  const start =
    row.period_start instanceof Date
      ? row.period_start.getTime()
      : String(row.period_start);
  return `${String(row.benefit_key)}|${start}|${String(row.slot)}`;
}

/** The waiver slots of one benefit month (`GOGOPASS_WITHDRAW_WAIVERS_PER_MONTH`). */
const WAIVER_SLOTS = Array.from(
  { length: ADMIN_V2_GOGOPASS_WAIVERS_PER_MONTH },
  (_, index) => index + 1,
);

/**
 * GoGoPass fee waivers and withdrawal fee coupons follow the withdrawals
 * they paid for, so the kept account's monthly waiver slots and per-member
 * coupon caps count them. Nothing is paid back or re-priced.
 *
 * #5862 X4: a waiver slot the kept account used in the same month
 * (`uniq_gogopass_monthly_benefit_slot`) keeps its number: the existing
 * slot wins, as every other clash rule here. The closed account's waiver
 * takes a free slot of that month on the kept account instead, so the
 * month counts every waiver the member used and gives no extra free
 * withdrawal; the slot number is part of the owner's unique key, re-derived
 * for the kept account as a missing-order claim's `dedupe_key` is. Only when
 * the kept month is full does it stay on the closed account (the member
 * already used more waivers than a month gives, and the full month gives no
 * more). Rows without a clash move first, keeping their numbers.
 */
const withdrawRecordsMover: MemberMergeMover = {
  fields: [
    'withdraw/schemas/gogopass-benefit-redemption.schema.ts::GoGoPassBenefitRedemption.user_id',
    'withdraw/schemas/withdraw-fee-coupon-redemption.schema.ts::WithdrawFeeCouponRedemption.user_id',
  ],
  async move(context) {
    const models = modelsOf(context);
    context.trail?.moved(
      'withdraw_fee_coupon_redemptions',
      await moveOwnerField(
        models.withdrawFeeCouponRedemptions.collection,
        'withdraw_fee_coupon_redemptions',
        'user_id',
        context,
      ),
    );
    const benefits = models.gogopassBenefitRedemptions.collection;
    const projection = {
      _id: 1,
      user_id: 1,
      benefit_key: 1,
      period_start: 1,
      slot: 1,
    };
    const used = new Set(
      (
        await findRows(
          benefits,
          {
            user_id: mongoose.trusted({
              $in: memberMergeStoredForms(context.keptId),
            }),
          },
          context.session,
          projection,
        )
      ).map(slotKey),
    );
    const ops: AnyBulkWriteOperation<Document>[] = [];
    const clashing: Row[] = [];
    for (const row of await findRows(
      benefits,
      {
        user_id: mongoose.trusted({
          $in: memberMergeStoredForms(context.closedId),
        }),
      },
      context.session,
      projection,
    )) {
      if (used.has(slotKey(row))) {
        clashing.push(row);
        continue;
      }
      used.add(slotKey(row));
      ops.push({
        updateOne: {
          filter: { _id: row._id, user_id: row.user_id },
          update: mongoose.trusted({
            $set: {
              user_id: memberMergeKeptValueFor(row.user_id, context.keptId),
            },
          }),
        },
      });
    }
    let slotsLeft = 0;
    for (const row of clashing) {
      const free =
        row.benefit_key === GOGOPASS_WITHDRAW_FEE_BENEFIT_KEY
          ? WAIVER_SLOTS.find((slot) => !used.has(slotKey({ ...row, slot })))
          : undefined;
      if (free === undefined) {
        slotsLeft += 1;
        continue;
      }
      used.add(slotKey({ ...row, slot: free }));
      ops.push({
        updateOne: {
          filter: { _id: row._id, user_id: row.user_id, slot: row.slot },
          update: mongoose.trusted({
            $set: {
              user_id: memberMergeKeptValueFor(row.user_id, context.keptId),
              slot: free,
            },
          }),
        },
      });
    }
    await writeOps(
      benefits,
      'gogopass_benefit_redemptions',
      ops,
      context.session,
      true,
    );
    context.trail?.moved('gogopass_benefit_redemptions', opIds(ops));
    context.trail?.left('gogopass_benefit_redemptions', slotsLeft);
    return {};
  },
};

/* ---------- 4. This month's quest points (AC 9) ---------- */

/** Net points (added less taken back), whole, never below 0: the preview's figure. */
export function memberMergeNetPoints(
  rows: readonly { type?: unknown; point?: unknown }[],
): number {
  let net = 0;
  for (const row of rows) {
    const point = Number(row.point);
    if (!Number.isFinite(point)) continue;
    net += row.type === 'remove' ? -point : point;
  }
  return Math.max(0, Math.trunc(net));
}

/**
 * The points rows of this Bangkok calendar month (`bangkokRewardPeriods`,
 * the preview's window) move; earlier months stay on the closed account
 * (AC 9), so a closed leaderboard month never changes.
 */
const questPointsMover: MemberMergeMover = {
  fields: ['point/schemas/point.schema.ts::Point.user_id'],
  async move(context) {
    const collection = modelsOf(context).points.collection;
    const { monthStart, nextMonthStart } = bangkokRewardPeriods(context.now);
    const thisMonth = {
      createdAt: mongoose.trusted({ $gte: monthStart, $lt: nextMonthStart }),
    };
    const rows = await findRows(
      collection,
      {
        ...thisMonth,
        user_id: mongoose.trusted({
          $in: memberMergeStoredForms(context.closedId),
        }),
      },
      context.session,
      { _id: 1, type: 1, point: 1 },
    );
    const moved = await moveOwnerField(
      collection,
      'points',
      'user_id',
      context,
      thisMonth,
    );
    if (moved.length !== rows.length) {
      throw new Error('member merge: points rows did not all move');
    }
    context.trail?.moved('points', moved);
    // Every points row still on the closed account is one of an earlier
    // month, left there on purpose (AC 9).
    context.trail?.left(
      'points',
      await collection.countDocuments(
        {
          user_id: mongoose.trusted({
            $in: memberMergeStoredForms(context.closedId),
          }),
        },
        { session: context.session },
      ),
    );
    return { questPoints: memberMergeNetPoints(rows) };
  },
};

/* ---------- 5. Claimed social rewards ---------- */

function socialKey(row: Row, userId: Types.ObjectId): string | null {
  try {
    return legacySocialPayoutKey(
      row.quest_id,
      userId.toHexString(),
      row.type,
      row.action,
    );
  } catch {
    return null;
  }
}

/**
 * A claimed social reward moves with its payout key re-derived for the kept
 * account (the key names the account), so the kept account cannot claim the
 * same quest's reward again and can still finish a claim the closed account
 * started. One the kept account already holds stays on the closed account.
 * A row whose stored key is not the closed account's derived key moves with
 * its key unchanged.
 */
const socialRewardMover: MemberMergeMover = {
  fields: ['point/schemas/social-reward.schema.ts::SocialReward.user_id'],
  async move(context) {
    const collection = modelsOf(context).socialRewards.collection;
    const projection = {
      _id: 1,
      user_id: 1,
      quest_id: 1,
      type: 1,
      action: 1,
      legacy_payout_key: 1,
    };
    const held = new Set(
      (
        await findRows(
          collection,
          {
            user_id: mongoose.trusted({
              $in: memberMergeStoredForms(context.keptId),
            }),
          },
          context.session,
          projection,
        )
      )
        .map((row) => row.legacy_payout_key)
        .filter((key): key is string => typeof key === 'string'),
    );
    const ops: AnyBulkWriteOperation<Document>[] = [];
    let heldLeft = 0;
    for (const row of await findRows(
      collection,
      {
        user_id: mongoose.trusted({
          $in: memberMergeStoredForms(context.closedId),
        }),
      },
      context.session,
      projection,
    )) {
      const stored = row.legacy_payout_key;
      const rekey =
        typeof stored === 'string' &&
        stored === socialKey(row, context.closedId)
          ? socialKey(row, context.keptId)
          : null;
      if (rekey && held.has(rekey)) {
        heldLeft += 1;
        continue;
      }
      if (rekey) held.add(rekey);
      ops.push({
        updateOne: {
          filter: { _id: row._id, user_id: row.user_id },
          update: mongoose.trusted({
            $set: {
              user_id: memberMergeKeptValueFor(row.user_id, context.keptId),
              ...(rekey ? { legacy_payout_key: rekey } : {}),
            },
          }),
        },
      });
    }
    await writeOps(collection, 'socialrewards', ops, context.session, true);
    context.trail?.moved('socialrewards', opIds(ops));
    context.trail?.left('socialrewards', heldLeft);
    return {};
  },
};

/* ---------- 6. Friends invited (AC 10) ---------- */

/**
 * #5862 X5: the inviter-chain read of the referral doors
 * (`referredByReader`), inside the merge's transaction, with the closed
 * account already pointing at the kept one. The merge writes that pointer
 * after the movers, so the walk sees the chains as they will be once it
 * commits. Friends this mover already moved read as moved (the session sees
 * its own writes).
 */
function mergedReferredByReader(context: MemberMergeMoveContext) {
  const users = modelsOf(context).users.collection;
  return referredByReader({
    findById: (id) => ({
      select: () => ({
        lean: () => ({
          exec: async () => {
            const row = (await users.findOne(
              { _id: id as Types.ObjectId },
              {
                session: context.session,
                projection: { _id: 1, referred_by: 1, merged_into_user_id: 1 },
              },
            )) as Row | null;
            return row && context.closedId.equals(String(row._id))
              ? { ...row, merged_into_user_id: context.keptId }
              : row;
          },
        }),
      }),
    }),
  });
}

/**
 * Friends whose `referred_by` names the closed account are now the kept
 * account's friends. The kept account keeps its own inviter, even when that
 * is the closed account (the referral lookups follow the merge pointer, so
 * `self_referral` stops a bonus on the member's own purchases). No bonus is
 * minted, settled, voided or redirected: referral payout records stay.
 *
 * #5862 X5: before a friend moves, the loop check every referral door runs
 * (`inviterChainReaches`, #2608): does the kept account's own inviter chain
 * reach that friend? Then the move would make the two each other's inviter,
 * directly or through people in between, and both would earn on each other.
 * Such a friend's inviter link is dropped instead (`referred_by` unset, as
 * the admin repair's undo does), and the merge records it: `removed.friends`
 * in the audit and the friend's id in `removed_ids.friends`, never a name.
 * A walk that runs out of reads drops the link too (fail closed, as the
 * doors refuse on it); a chain whose merge link cannot be followed aborts
 * the merge.
 */
const friendsMover: MemberMergeMover = {
  fields: ['user/schemas/user.schema.ts::User.referred_by'],
  async move(context) {
    const users = modelsOf(context).users.collection;
    const read = mergedReferredByReader(context);
    const closedForms = memberMergeStoredForms(context.closedId);
    const dropped: unknown[] = [];
    for (const row of await findRows(
      users,
      {
        _id: mongoose.trusted({ $nin: [context.keptId, context.closedId] }),
        referred_by: mongoose.trusted({ $in: closedForms }),
      },
      context.session,
      { _id: 1 },
    )) {
      if (
        await inviterChainReaches(
          read,
          context.keptId.toHexString(),
          String(row._id),
        )
      ) {
        dropped.push(row._id);
      }
    }
    if (dropped.length > 0) {
      const result = await users.updateMany(
        {
          _id: mongoose.trusted({ $in: dropped as never[] }),
          referred_by: mongoose.trusted({ $in: closedForms }),
        },
        { $unset: { referred_by: '' } },
        { session: context.session },
      );
      if (result.modifiedCount !== dropped.length) {
        throw new Error(
          'member merge: users.referred_by links did not all drop',
        );
      }
    }
    const friends = await moveOwnerField(
      users,
      'users.referred_by',
      'referred_by',
      context,
      { _id: mongoose.trusted({ $nin: [context.keptId, context.closedId] }) },
    );
    context.trail?.moved('friends', friends);
    // Listed only when a link was dropped, so a merge with no loop keeps the
    // record it always had.
    if (dropped.length > 0) context.trail?.removed('friends', dropped);
    return { friendsInvited: friends.length };
  },
};

/* ---------- 7. Missing-order claims ---------- */

function claimKey(row: Row, userId: Types.ObjectId): string | null {
  if (row.order_id === undefined || row.order_id === null) return null;
  return buildMissionOrderDedupeKey(
    userId.toHexString(),
    row.offer_id,
    row.order_id,
  );
}

/**
 * A missing-order claim moves, so an open one pays the kept account when it
 * is approved (AC 7). Its `dedupe_key` names the member, so it is re-derived
 * for the kept account: the kept account cannot claim the same order again.
 * A claim the kept account already made for the same order stays on the
 * closed account (never two claims for one order on one account).
 */
const missingOrderMover: MemberMergeMover = {
  fields: ['offer/schemas/missing-order.schema.ts::MissionOrder.user_id'],
  async move(context) {
    const collection = modelsOf(context).missionOrders.collection;
    const projection = {
      _id: 1,
      user_id: 1,
      offer_id: 1,
      order_id: 1,
      dedupe_key: 1,
    };
    const held = new Set(
      (
        await findRows(
          collection,
          {
            user_id: mongoose.trusted({
              $in: memberMergeStoredForms(context.keptId),
            }),
          },
          context.session,
          projection,
        )
      )
        .map((row) => row.dedupe_key)
        .filter((key): key is string => typeof key === 'string'),
    );
    const ops: AnyBulkWriteOperation<Document>[] = [];
    let heldLeft = 0;
    for (const row of await findRows(
      collection,
      {
        user_id: mongoose.trusted({
          $in: memberMergeStoredForms(context.closedId),
        }),
      },
      context.session,
      projection,
    )) {
      const stored = row.dedupe_key;
      const rekey =
        typeof stored === 'string' && stored === claimKey(row, context.closedId)
          ? claimKey(row, context.keptId)
          : null;
      if (rekey && held.has(rekey)) {
        heldLeft += 1;
        continue;
      }
      if (rekey) held.add(rekey);
      ops.push({
        updateOne: {
          filter: { _id: row._id, user_id: row.user_id },
          update: mongoose.trusted({
            $set: {
              user_id: memberMergeKeptValueFor(row.user_id, context.keptId),
              ...(rekey ? { dedupe_key: rekey } : {}),
            },
          }),
        },
      });
    }
    await writeOps(collection, 'missionorders', ops, context.session, true);
    context.trail?.moved('missionorders', opIds(ops));
    context.trail?.left('missionorders', heldLeft);
    return {};
  },
};

/* ---------- 8. Push devices (#4336 slice C movers) ---------- */

/**
 * #4336 push-device review M-D1: a device registration is a session, not
 * member data. The app registers a device while its account is signed in and
 * unregisters it on sign-out. The merge ends the closed account's sessions in
 * this transaction, so it deletes the closed account's device rows (both
 * stored id forms) exactly as a sign-out would, and records their ids, never
 * their tokens. The kept account gains none: a device is registered for it
 * again on its next sign-in there, a sign-in forwarded through the kept
 * account's own checks (founder answer 1 A), under the kept account's own
 * push settings. Moving the rows instead would leave a signed-out or shared
 * device receiving the kept member's balance and withdrawal pushes with no
 * session that could unregister it. This differs from the refined spec's
 * step 8 ("push devices move"); the founder can reverse it.
 */
const pushDeviceMover: MemberMergeMover = {
  fields: ['notification/schemas/push-device.schema.ts::PushDevice.user_id'],
  async move(context) {
    const collection = modelsOf(context).pushDevices.collection;
    const removed: unknown[] = [];
    for (const form of memberMergeStoredForms(context.closedId)) {
      const ids = (
        await findRows(collection, { user_id: form }, context.session, {
          _id: 1,
        })
      ).map((row) => row._id);
      if (ids.length === 0) continue;
      const result = await collection.deleteMany(
        { user_id: form, _id: mongoose.trusted({ $in: ids as never[] }) },
        { session: context.session },
      );
      if (result.deletedCount !== ids.length) {
        throw new Error('member merge: pushdevices rows did not all go');
      }
      removed.push(...ids);
    }
    context.trail?.removed('push_devices', removed);
    return {};
  },
};

/**
 * The movers, in the order the merge runs them: slice B2's money and records,
 * then the push devices (removed at the merge, like sign-out). Memberships
 * (GoGoPass), pilot slots, consent and sign-in identities wait on founder
 * decisions, so the frame still answers 501.
 */
export const MEMBER_MERGE_RECORD_MOVERS: readonly MemberMergeMover[] = [
  ledgerMover,
  payoutMethodMover,
  withdrawRecordsMover,
  questPointsMover,
  socialRewardMover,
  friendsMover,
  missingOrderMover,
  pushDeviceMover,
];
