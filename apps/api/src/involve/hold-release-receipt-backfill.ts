import mongoose from 'mongoose';
import { ObjectId, type Db } from 'mongodb';

import {
  canonicalConversionStatus,
  isFinalConversionStatus,
  isReleasableQuarantineReason,
  RELEASABLE_QUARANTINE_REASONS,
} from 'src/common/conversion-status';
import { parseUserIdFromAffSub1 } from 'src/withdraw/conversion-user-id.util';

import {
  HOLD_RELEASE_FIELD,
  holdReleaseOf,
  type HoldReleaseReceipt,
} from './hold-release-receipt';
import {
  PROGRAMME_HOLD_FIELD,
  QUARANTINE_STATUS,
} from './postback-attribution';

/**
 * #3108 item 2 (founder decision, 30 Oct 2026): a one-time backfill of the
 * release receipt (`hold_release`, hold-release-receipt.ts) on orders an
 * operator released before receipts existed.
 *
 * WHY. Since #4085 a reviewed release writes a receipt, and later partner
 * notices read it: the authoritative pull counts the order as attributed, so
 * the partner's status lands under the forward-only rules instead of the order
 * being held again, and a postback other than a rejection never changes the
 * order (#4091). A release made before #4085 has no receipt, so neither rule
 * covers it.
 *
 * WHERE EACH RECEIPT COMES FROM. The audit entry the reviewed release writes
 * once the order has moved (`conversion.quarantine_release` in
 * `admin_activity_events`, written by
 * `AdminService.releaseQuarantinedConversion`):
 * - `at` is the entry's `occurred_at`. A live release stamps the instant just
 *   before its own write and the entry is written just after it, so the two
 *   differ by that one write. The order's `raw.released_at` is never read: a
 *   partner payload can write `raw`.
 * - `by` is the entry's `actor_label`, else its `actor_id`, trimmed: the rule
 *   a live release uses (`actor.label || actor.id`).
 * - `reason` is the entry's `metadata.flag_reason`. Entries written before
 *   17 Oct 2026 carry none, and their summary names the reason instead
 *   ("Released <reason> quarantine on conversion <id>"). The reason must equal
 *   the order's own `flag_reason`, which the release keeps.
 * An entry that cannot supply all three gets no receipt. Nothing is invented.
 *
 * WHAT IS WRITTEN. Only `receipt_to_write` (see BACKFILL_CASES): exactly one
 * entry, audited before RECEIPTS_WRITTEN_FROM, for exactly one stored order
 * that has no receipt, is not held now, keeps the released reason, is pending
 * or final, carries no flagged-programme hold, and belongs to a member whose
 * account exists, is not erased and has no deletion pending (#3108 item 2b:
 * an account a deletion request is closing is left to a person, as the claim
 * attach refuses `user_deletion_pending`). One `$set` of `hold_release` per
 * order, guarded by `receiptWriteFilter`, so a re-run or a concurrent release
 * never overwrites a receipt and an order held again never gets one. No
 * status, amount, flag, `raw` or approval time is written, and `updatedAt` is
 * left as it is.
 *
 * OUTPUT. Counts only: no conversion id, member, email or amount. Beside the
 * cases: why each `state_mismatch` order failed, the selected orders by stored
 * status, the approved ones with no saved #3106 lock (the pull may re-price
 * those once they carry a receipt, and that moves the member's running
 * balance), the receipts dated before the cut-off when the run started (0
 * before the first apply), and failed writes by error name and code.
 */

/** The action `AdminService.releaseQuarantinedConversion` audits under. */
export const RELEASE_AUDIT_ACTION = 'conversion.quarantine_release';

/**
 * #4085 (ddb8cf832), the first code that writes a receipt, merged at
 * 2026-10-26 11:15:18 +07:00, and production runs main's code only after a
 * promote. A release audited before this instant wrote no receipt. One
 * audited from this instant on may have written its own, so it is never given
 * one here. Every live receipt is therefore dated after this instant and
 * every backfilled one before it.
 */
export const RECEIPTS_WRITTEN_FROM = new Date('2026-10-26T04:15:18.000Z');

/**
 * The counted cases, one per order the entries name. Only `receipt_to_write`
 * is written. The exclusions are checked in the order listed after it, and
 * the first that applies wins. The member cases: `no_member` (no member id,
 * or one that is not a 24-hex ObjectId and so cannot be looked up),
 * `member_account_missing` (no `users` document), `member_erased`
 * (`anonymized_at` set) and `member_deletion_pending` (`deletion_requested_at`
 * set, not yet anonymized).
 */
const BACKFILL_CASES = [
  'receipt_to_write',
  'order_missing',
  'order_ambiguous',
  'already_has_receipt',
  're_held',
  'several_entries',
  'missing_time',
  'missing_actor',
  'entry_after_receipts',
  'state_mismatch',
  'no_member',
  'member_account_missing',
  'member_erased',
  'member_deletion_pending',
] as const;

export type BackfillCase = (typeof BACKFILL_CASES)[number];

/**
 * Why an order is `state_mismatch`: the first of these checks it fails, in
 * this order. Counted beside the cases; the counts add up to
 * `cases.state_mismatch`.
 */
const STATE_MISMATCH_CAUSES = [
  'reason_unreadable',
  'reason_not_releasable',
  'reason_differs',
  'status_not_pending_or_final',
  'receipt_malformed',
  'programme_hold',
] as const;

export type StateMismatchCause = (typeof STATE_MISMATCH_CAUSES)[number];

/**
 * The selected orders by stored status: `pending`; `approved` (approved or
 * legacy paid); `rejected` (rejected, reversed, cancelled or declined).
 */
const RECEIPT_STATUS_GROUPS = ['pending', 'approved', 'rejected'] as const;

export type ReceiptStatusGroup = (typeof RECEIPT_STATUS_GROUPS)[number];

/** A member's account as the store reads it; no entry means no account. */
export type MemberState = 'live' | 'erased' | 'deletion_pending';

/** The server-side time limit on every command. */
const MAX_TIME_MS = 30_000;
/** More entries, or more released orders without a receipt: refuse. */
const ENTRY_LIMIT = 10_000;
/** Orders read per batch, so at most this many members per batch too. */
const ROW_BATCH = 200;
const OBJECT_ID_HEX = /^[a-f0-9]{24}$/;
const SUMMARY_REASON = /^Released (\S+) quarantine on conversion (\S+)$/;
/** A failed write's label: an identifier-like name, and a system code. */
const ERROR_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const ERROR_CODE = /^[A-Z][A-Z0-9_]{1,31}$/;

const ENTRY_PROJECTION = {
  _id: 0,
  entity_id: 1,
  occurred_at: 1,
  actor_type: 1,
  actor_id: 1,
  actor_label: 1,
  summary: 1,
  'metadata.flag_reason': 1,
};

const ROW_PROJECTION = {
  _id: 1,
  conversion_id: 1,
  source: 1,
  conversion_status: 1,
  flag_reason: 1,
  [HOLD_RELEASE_FIELD]: 1,
  [PROGRAMME_HOLD_FIELD]: 1,
  user_id: 1,
  aff_sub1: 1,
  // #3106: whether the order carries a saved lock, computed by the server with
  // the wallet aggregation's own test (conversion-payout-stages.ts), so the
  // amount itself is never read.
  saved_cashback_lock: {
    $and: [
      { $isNumber: '$locked_cashback' },
      { $gte: ['$locked_cashback', 0] },
    ],
  },
};

/** One `conversion.quarantine_release` audit entry, as read. */
export type ReleaseEntry = {
  entity_id?: unknown;
  occurred_at?: unknown;
  actor_type?: unknown;
  actor_id?: unknown;
  actor_label?: unknown;
  summary?: unknown;
  metadata?: unknown;
};

/** The order fields the plan reads: no amount and no `raw`. */
export type BackfillRow = {
  _id?: unknown;
  conversion_id?: unknown;
  source?: unknown;
  conversion_status?: unknown;
  flag_reason?: unknown;
  hold_release?: unknown;
  programme_cashback_held_at?: unknown;
  user_id?: unknown;
  aff_sub1?: unknown;
  /** True when the order carries a saved #3106 lock (ROW_PROJECTION). */
  saved_cashback_lock?: unknown;
};

/** One receipt to write, and the stored status the order must still have. */
export type ReceiptWrite = {
  rowId: unknown;
  status: unknown;
  receipt: HoldReleaseReceipt;
};

export type HoldReleaseBackfillStore = {
  /** Every release audit entry. Refuses a read over its limit. */
  releaseEntries(): Promise<ReleaseEntry[]>;
  /** The orders stored under these conversion ids. */
  rowsFor(conversionIds: number[]): Promise<BackfillRow[]>;
  /**
   * The account state of each member id (lower-case 24-hex) that has a
   * `users` document. An id with no account is absent.
   */
  memberStates(memberIds: string[]): Promise<Map<string, MemberState>>;
  /** The conversion ids of orders that read as released with no receipt. */
  releasedWithoutReceiptIds(): Promise<unknown[]>;
  /** Writes one receipt if the order is still as read. True when it wrote. */
  writeReceipt(write: ReceiptWrite): Promise<boolean>;
  /** Orders on a releasable hold that carry a backfilled receipt. */
  openHoldsWithBackfilledReceipt(): Promise<number>;
  /**
   * Receipts dated before RECEIPTS_WRITTEN_FROM, on any order: exactly what
   * the rollback `$unset` would remove.
   */
  receiptsDatedBeforeCutoff(): Promise<number>;
};

export type HoldReleaseBackfillReport = {
  mode: 'dry-run' | 'apply';
  receipts_written_from: string;
  entries_read: number;
  orders: number;
  cases: Record<BackfillCase, number>;
  /** Of `state_mismatch`: the first check each order fails. */
  state_mismatch_by_cause: Record<StateMismatchCause, number>;
  /** Of `receipt_to_write`: by stored status (RECEIPT_STATUS_GROUPS). */
  receipt_to_write_by_status: Record<ReceiptStatusGroup, number>;
  /**
   * Of the approved ones: no saved #3106 lock. The pull may re-price these
   * once they carry a receipt, even after a withdrawal, and the change moves
   * the member's running balance. While CASHBACK_LOCK_ENABLED is not `1` no
   * saved lock is read either, so then every approved one may move.
   */
  receipt_to_write_approved_without_lock: number;
  /** Of `receipt_to_write`: pending orders on a network other than Involve. */
  receipt_to_write_pending_non_involve: number;
  released_without_entry: number;
  /**
   * Read before any write: 0 before the first apply (no live receipt predates
   * the cut-off), then the number the applies wrote.
   */
  receipts_dated_before_cutoff: number;
  open_holds_with_backfilled_receipt: number;
  writes: {
    written: number;
    changed_since_read: number;
    failed: number;
    /** Failed writes by error name and code (`failedWriteLabel`). */
    failed_by_error: Record<string, number>;
  } | null;
};

/**
 * `--apply` writes; `--dry-run` wins over it, so a copied command carrying
 * both never writes. `--confirm-target=<hosts>/<database>` is checked by the
 * script before it connects. Any other argument is refused.
 */
export function parseHoldReleaseBackfillArgs(argv: readonly string[]): {
  apply: boolean;
  confirmTarget: string | undefined;
} {
  let confirmTarget: string | undefined;
  for (const arg of argv) {
    if (arg === '--apply' || arg === '--dry-run') continue;
    if (arg.startsWith('--confirm-target=')) {
      confirmTarget = arg.slice('--confirm-target='.length);
      continue;
    }
    throw new Error(`Unknown argument: ${arg}`);
  }
  return {
    apply: argv.includes('--apply') && !argv.includes('--dry-run'),
    confirmTarget,
  };
}

/**
 * The guard on each write: the same order, still in the status and with the
 * reason the plan read, still with no receipt and no flagged-programme hold.
 */
export function receiptWriteFilter(
  write: ReceiptWrite,
): Record<string, unknown> {
  return {
    _id: write.rowId,
    conversion_status: write.status,
    flag_reason: write.receipt.reason,
    [HOLD_RELEASE_FIELD]: mongoose.trusted({ $exists: false }),
    [PROGRAMME_HOLD_FIELD]: mongoose.trusted({ $exists: false }),
  };
}

function conversionIdOf(value: string): number | null {
  if (!/^\d{1,16}$/.test(value)) return null;
  const id = Number(value);
  return Number.isSafeInteger(id) ? id : null;
}

/**
 * The order's member as the ingest reads it: `user_id`, else `aff_sub1`. An
 * id that is not a 24-hex ObjectId cannot be looked up, so it reads as none.
 */
function memberIdOf(row: BackfillRow): string | null {
  const direct =
    row.user_id === undefined || row.user_id === null
      ? ''
      : String(row.user_id).trim().toLowerCase();
  if (direct) return OBJECT_ID_HEX.test(direct) ? direct : null;
  const tagged = parseUserIdFromAffSub1(
    typeof row.aff_sub1 === 'string' ? row.aff_sub1 : undefined,
  );
  return tagged === null ? null : tagged.toLowerCase();
}

function entryTimeOf(entry: ReleaseEntry): Date | null {
  return entry.occurred_at instanceof Date &&
    Number.isFinite(entry.occurred_at.getTime())
    ? entry.occurred_at
    : null;
}

/** The releaser a live release records: `actor.label || actor.id`, trimmed. */
function entryReleaserOf(entry: ReleaseEntry): string | null {
  if (entry.actor_type !== 'admin') return null;
  const label = typeof entry.actor_label === 'string' ? entry.actor_label : '';
  const id = typeof entry.actor_id === 'string' ? entry.actor_id : '';
  const releaser = (label || id).trim();
  return releaser === '' ? null : releaser;
}

/** The hold reason an entry names: `metadata.flag_reason`, else its summary. */
function entryReasonOf(
  entry: ReleaseEntry,
  conversionId: number,
): string | null {
  const metadata =
    entry.metadata &&
    typeof entry.metadata === 'object' &&
    !Array.isArray(entry.metadata)
      ? (entry.metadata as Record<string, unknown>)
      : {};
  if (
    typeof metadata.flag_reason === 'string' &&
    metadata.flag_reason.trim() !== ''
  ) {
    return metadata.flag_reason;
  }
  const match =
    typeof entry.summary === 'string'
      ? SUMMARY_REASON.exec(entry.summary)
      : null;
  return match !== null && conversionIdOf(match[2]) === conversionId
    ? match[1]
    : null;
}

/**
 * The first state check an order fails once its entry named a reason, or null
 * when it passes them all (STATE_MISMATCH_CAUSES, after `reason_unreadable`).
 */
function stateMismatchOf(
  row: BackfillRow,
  status: string,
  reason: string,
): StateMismatchCause | null {
  if (!isReleasableQuarantineReason(reason)) return 'reason_not_releasable';
  if (row.flag_reason !== reason) return 'reason_differs';
  if (!(status === 'pending' || isFinalConversionStatus(status))) {
    return 'status_not_pending_or_final';
  }
  if (row.hold_release !== undefined) return 'receipt_malformed';
  if (row.programme_cashback_held_at !== undefined) return 'programme_hold';
  return null;
}

/** The group of a selected order's status: pending, or a final status. */
function receiptStatusGroupOf(status: string): ReceiptStatusGroup {
  if (status === 'pending') return 'pending';
  return canonicalConversionStatus(status) === 'approved'
    ? 'approved'
    : 'rejected';
}

/**
 * A failed write's error as a label for the counts: its name, and its code
 * when it has one (`MongoServerError:11000`, `Error:ECONNRESET`). Never its
 * message, which can quote a key or a value. A name of any other shape reads
 * as `Error`, and a code of any other shape is left out.
 */
function failedWriteLabel(error: unknown): string {
  const fields: Record<string, unknown> =
    error !== null && typeof error === 'object'
      ? (error as Record<string, unknown>)
      : {};
  const name =
    typeof fields.name === 'string' && ERROR_NAME.test(fields.name)
      ? fields.name
      : 'Error';
  const code =
    typeof fields.code === 'number' && Number.isSafeInteger(fields.code)
      ? String(fields.code)
      : typeof fields.code === 'string' && ERROR_CODE.test(fields.code)
        ? fields.code
        : null;
  return code === null ? name : `${name}:${code}`;
}

/** A zero count for each name, in the listed order. */
function zeroCounts<Name extends string>(
  names: readonly Name[],
): Record<Name, number> {
  return Object.fromEntries(names.map((name) => [name, 0])) as Record<
    Name,
    number
  >;
}

type OrderPlan = {
  case: BackfillCase;
  stateMismatch?: StateMismatchCause;
  write?: ReceiptWrite;
  statusGroup?: ReceiptStatusGroup;
  approvedWithoutLock?: boolean;
  pendingNonInvolve?: boolean;
};

/** The case for one order the entries name, and its receipt if it gets one. */
function planOrder(
  conversionId: number,
  entries: readonly ReleaseEntry[],
  rows: readonly BackfillRow[],
  members: ReadonlyMap<string, MemberState>,
): OrderPlan {
  if (rows.length === 0) return { case: 'order_missing' };
  if (rows.length > 1) return { case: 'order_ambiguous' };
  const row = rows[0];
  if (holdReleaseOf(row) !== null) return { case: 'already_has_receipt' };
  const status =
    typeof row.conversion_status === 'string'
      ? row.conversion_status.trim().toLowerCase()
      : '';
  // Held again: the Held screen still offers Release, and that release writes
  // the real receipt. A receipt here would read as already released.
  if (status === QUARANTINE_STATUS) return { case: 're_held' };
  // Never pick between two releases.
  if (entries.length > 1) return { case: 'several_entries' };
  const entry = entries[0];
  const at = entryTimeOf(entry);
  if (at === null) return { case: 'missing_time' };
  const by = entryReleaserOf(entry);
  if (by === null) return { case: 'missing_actor' };
  if (at.getTime() >= RECEIPTS_WRITTEN_FROM.getTime()) {
    return { case: 'entry_after_receipts' };
  }
  const reason = entryReasonOf(entry, conversionId);
  if (reason === null) {
    return { case: 'state_mismatch', stateMismatch: 'reason_unreadable' };
  }
  const mismatch = stateMismatchOf(row, status, reason);
  if (mismatch !== null) {
    return { case: 'state_mismatch', stateMismatch: mismatch };
  }
  const member = memberIdOf(row);
  if (member === null) return { case: 'no_member' };
  const account = members.get(member);
  if (account === undefined) return { case: 'member_account_missing' };
  if (account === 'erased') return { case: 'member_erased' };
  if (account === 'deletion_pending') {
    return { case: 'member_deletion_pending' };
  }
  const source =
    typeof row.source === 'string' ? row.source.trim().toLowerCase() : '';
  const statusGroup = receiptStatusGroupOf(status);
  return {
    case: 'receipt_to_write',
    write: {
      rowId: row._id,
      status: row.conversion_status,
      receipt: { at, by, reason },
    },
    statusGroup,
    approvedWithoutLock:
      statusGroup === 'approved' && row.saved_cashback_lock !== true,
    pendingNonInvolve:
      status === 'pending' && source !== '' && source !== 'involve',
  };
}

/**
 * Plans every order the release entries name and, with `apply`, writes the
 * selected receipts batch by batch. A dry run and an apply count the same
 * cases. A write that finds the order changed is counted, never retried.
 */
export async function runHoldReleaseBackfill(
  store: HoldReleaseBackfillStore,
  options: { apply: boolean },
): Promise<HoldReleaseBackfillReport> {
  // Before any write: what the rollback filter would remove right now.
  const receiptsDatedBeforeCutoff = await store.receiptsDatedBeforeCutoff();
  const entries = await store.releaseEntries();
  const orders = new Map<number, ReleaseEntry[]>();
  const unreadable = new Set<string>();
  for (const entry of entries) {
    const named = typeof entry.entity_id === 'string' ? entry.entity_id : '';
    const conversionId = conversionIdOf(named);
    if (conversionId === null) {
      unreadable.add(named);
      continue;
    }
    orders.set(conversionId, [...(orders.get(conversionId) ?? []), entry]);
  }

  const cases = zeroCounts(BACKFILL_CASES);
  const stateMismatchByCause = zeroCounts(STATE_MISMATCH_CAUSES);
  const receiptToWriteByStatus = zeroCounts(RECEIPT_STATUS_GROUPS);
  cases.order_missing += unreadable.size;

  // Orders that read as released but have no entry at all: counted, never
  // written (for example a SEC-9 hold the pull confirmed before #4085).
  let releasedWithoutEntry = 0;
  for (const value of await store.releasedWithoutReceiptIds()) {
    const conversionId =
      typeof value === 'number' ? value : conversionIdOf(String(value));
    if (conversionId === null || !orders.has(conversionId)) {
      releasedWithoutEntry += 1;
    }
  }

  let approvedWithoutLock = 0;
  let pendingNonInvolve = 0;
  const writes: HoldReleaseBackfillReport['writes'] = options.apply
    ? { written: 0, changed_since_read: 0, failed: 0, failed_by_error: {} }
    : null;
  const conversionIds = [...orders.keys()].sort((left, right) => left - right);
  for (let start = 0; start < conversionIds.length; start += ROW_BATCH) {
    const batch = conversionIds.slice(start, start + ROW_BATCH);
    const rowsById = new Map<number, BackfillRow[]>();
    for (const row of await store.rowsFor(batch)) {
      const conversionId = Number(row.conversion_id);
      rowsById.set(conversionId, [...(rowsById.get(conversionId) ?? []), row]);
    }
    const memberIds = new Set<string>();
    for (const rows of rowsById.values()) {
      const member = rows.length === 1 ? memberIdOf(rows[0]) : null;
      if (member !== null) memberIds.add(member);
    }
    const members = await store.memberStates([...memberIds]);
    for (const conversionId of batch) {
      const plan = planOrder(
        conversionId,
        orders.get(conversionId) ?? [],
        rowsById.get(conversionId) ?? [],
        members,
      );
      cases[plan.case] += 1;
      if (plan.stateMismatch !== undefined) {
        stateMismatchByCause[plan.stateMismatch] += 1;
      }
      if (plan.statusGroup !== undefined) {
        receiptToWriteByStatus[plan.statusGroup] += 1;
      }
      if (plan.approvedWithoutLock === true) approvedWithoutLock += 1;
      if (plan.pendingNonInvolve === true) pendingNonInvolve += 1;
      if (writes === null || plan.write === undefined) continue;
      try {
        if (await store.writeReceipt(plan.write)) writes.written += 1;
        else writes.changed_since_read += 1;
      } catch (error) {
        // Counted by name and code only; the script exits non-zero.
        writes.failed += 1;
        const label = failedWriteLabel(error);
        writes.failed_by_error[label] =
          (writes.failed_by_error[label] ?? 0) + 1;
      }
    }
  }

  return {
    mode: options.apply ? 'apply' : 'dry-run',
    receipts_written_from: RECEIPTS_WRITTEN_FROM.toISOString(),
    entries_read: entries.length,
    orders: orders.size + unreadable.size,
    cases,
    state_mismatch_by_cause: stateMismatchByCause,
    receipt_to_write_by_status: receiptToWriteByStatus,
    receipt_to_write_approved_without_lock: approvedWithoutLock,
    receipt_to_write_pending_non_involve: pendingNonInvolve,
    released_without_entry: releasedWithoutEntry,
    receipts_dated_before_cutoff: receiptsDatedBeforeCutoff,
    open_holds_with_backfilled_receipt:
      await store.openHoldsWithBackfilledReceipt(),
    writes,
  };
}

/**
 * The store on a live database: projected reads (no amount, no `raw`, no
 * member contact; the saved #3106 lock is read as a yes or no the server
 * computes), `maxTimeMS` on every command, orders and members read in
 * batches of at most ROW_BATCH ids, and one guarded `updateOne` per receipt.
 * It never creates an index or a collection.
 */
export function mongoHoldReleaseBackfillStore(
  db: Db,
  limits: { maxTimeMS?: number; entryLimit?: number } = {},
): HoldReleaseBackfillStore {
  const maxTimeMS = limits.maxTimeMS ?? MAX_TIME_MS;
  const entryLimit = limits.entryLimit ?? ENTRY_LIMIT;
  const conversions = db.collection('conversions');
  return {
    releaseEntries: async () => {
      const entries = await db
        .collection('admin_activity_events')
        .find(
          { action: RELEASE_AUDIT_ACTION, entity_type: 'conversion' },
          { projection: ENTRY_PROJECTION, limit: entryLimit + 1, maxTimeMS },
        )
        .toArray();
      if (entries.length > entryLimit) {
        throw new Error(
          `More than ${entryLimit} release entries: refusing to plan on a partial read.`,
        );
      }
      return entries as unknown as ReleaseEntry[];
    },
    rowsFor: async (conversionIds) =>
      (await conversions
        .find(
          { conversion_id: mongoose.trusted({ $in: conversionIds }) },
          { projection: ROW_PROJECTION, maxTimeMS },
        )
        .toArray()) as unknown as BackfillRow[],
    memberStates: async (memberIds) => {
      const ids = memberIds.filter((id) => OBJECT_ID_HEX.test(id));
      const states = new Map<string, MemberState>();
      if (ids.length === 0) return states;
      const users = await db
        .collection('users')
        .find(
          { _id: mongoose.trusted({ $in: ids.map((id) => new ObjectId(id)) }) },
          {
            projection: { _id: 1, anonymized_at: 1, deletion_requested_at: 1 },
            maxTimeMS,
          },
        )
        .toArray();
      for (const user of users) {
        const id = String(user._id).toLowerCase();
        if (user.anonymized_at !== undefined && user.anonymized_at !== null) {
          states.set(id, 'erased');
        } else if (
          // The claim attach's own test (conversion-ingest.service.ts).
          user.deletion_requested_at !== undefined &&
          user.deletion_requested_at !== null
        ) {
          states.set(id, 'deletion_pending');
        } else {
          states.set(id, 'live');
        }
      }
      return states;
    },
    releasedWithoutReceiptIds: async () => {
      const rows = await conversions
        .find(
          {
            conversion_status: mongoose.trusted({ $ne: QUARANTINE_STATUS }),
            flag_reason: mongoose.trusted({
              $in: [...RELEASABLE_QUARANTINE_REASONS],
            }),
            [HOLD_RELEASE_FIELD]: mongoose.trusted({ $exists: false }),
          },
          {
            projection: { _id: 0, conversion_id: 1 },
            limit: entryLimit + 1,
            maxTimeMS,
          },
        )
        .toArray();
      if (rows.length > entryLimit) {
        throw new Error(
          `More than ${entryLimit} released orders without a receipt: refusing to count on a partial read.`,
        );
      }
      return rows.map((row) => row.conversion_id);
    },
    writeReceipt: async (write) => {
      const result = await conversions.updateOne(
        receiptWriteFilter(write),
        {
          $set: {
            [HOLD_RELEASE_FIELD]: {
              at: write.receipt.at,
              by: write.receipt.by,
              reason: write.receipt.reason,
            },
          },
        },
        { maxTimeMS },
      );
      return result.modifiedCount === 1;
    },
    openHoldsWithBackfilledReceipt: () =>
      conversions.countDocuments(
        {
          conversion_status: QUARANTINE_STATUS,
          flag_reason: mongoose.trusted({
            $in: [...RELEASABLE_QUARANTINE_REASONS],
          }),
          [`${HOLD_RELEASE_FIELD}.at`]: mongoose.trusted({
            $lt: RECEIPTS_WRITTEN_FROM,
          }),
        },
        { maxTimeMS },
      ),
    receiptsDatedBeforeCutoff: () =>
      conversions.countDocuments(
        {
          [`${HOLD_RELEASE_FIELD}.at`]: mongoose.trusted({
            $lt: RECEIPTS_WRITTEN_FROM,
          }),
        },
        { maxTimeMS },
      ),
  };
}
