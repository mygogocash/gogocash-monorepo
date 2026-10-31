import { isReleasableQuarantineReason } from 'src/common/conversion-status';

import {
  type BackfillRow,
  type HoldReleaseBackfillStore,
  type MemberState,
  parseHoldReleaseBackfillArgs,
  RECEIPTS_WRITTEN_FROM,
  type ReceiptWrite,
  receiptWriteFilter,
  type ReleaseEntry,
  runHoldReleaseBackfill,
} from './hold-release-receipt-backfill';

const MEMBER = 'a'.repeat(24);
const ERASED = 'b'.repeat(24);
const GONE = 'c'.repeat(24);
const LEAVING = 'd'.repeat(24);
const OPS = 'ops@gogocash.co';
// Before the cut-off, from the era whose entries carry metadata.flag_reason.
const BEFORE = new Date('2026-10-20T03:00:00.000Z');
// Before 17 Oct 2026: the entry's metadata has no flag_reason.
const OLD = new Date('2026-09-02T03:00:00.000Z');
// After #4085 merged: a release that may have written its own receipt.
const AFTER = new Date('2026-10-26T05:00:00.000Z');

function entry(
  id: string | number,
  overrides: Partial<ReleaseEntry> = {},
): ReleaseEntry {
  return {
    entity_id: String(id),
    occurred_at: BEFORE,
    actor_type: 'admin',
    actor_id: 'admin-1',
    actor_label: OPS,
    summary: `Released unmatched_attribution quarantine on conversion ${id}`,
    metadata: {
      conversion_id: String(id),
      flag_reason: 'unmatched_attribution',
    },
    ...overrides,
  };
}

function order(id: number, overrides: Partial<BackfillRow> = {}): BackfillRow {
  return {
    _id: `row-${id}`,
    conversion_id: id,
    source: 'involve',
    conversion_status: 'approved',
    flag_reason: 'unmatched_attribution',
    user_id: MEMBER,
    ...overrides,
  };
}

function seed() {
  const entries: ReleaseEntry[] = [
    entry(1001),
    entry(1002, {
      occurred_at: OLD,
      actor_label: '',
      actor_id: 'admin-7',
      metadata: { conversion_id: '1002' },
    }),
    entry(1003, {
      summary: 'Released predates_mint quarantine on conversion 1003',
      metadata: { conversion_id: '1003', flag_reason: 'predates_mint' },
    }),
    entry(1004),
    entry(1004, { occurred_at: AFTER }),
    entry(1005),
    entry(1006),
    entry(1006, { occurred_at: OLD }),
    entry(1007, { actor_label: '', actor_id: '' }),
    entry(1008, { occurred_at: '2026-10-20T03:00:00.000Z' }),
    entry(1009, { occurred_at: AFTER }),
    entry(1010),
    entry('abc'),
    entry(1011),
    entry(1012),
    entry(1013),
    entry(1014),
    entry(1015),
    entry(1016, {
      metadata: {},
      summary: 'Released unmatched_attribution quarantine on conversion 9999',
    }),
    entry(1017, { actor_type: 'system' }),
    entry(1018),
    entry(1019),
    entry(1020),
    entry(1021),
    entry(1022),
    // Exactly at the cut-off, to the millisecond: it may have written its own.
    entry(1023, { occurred_at: new Date(RECEIPTS_WRITTEN_FROM.getTime()) }),
    // The entry and the order agree on a reason no release accepts.
    entry(1024, {
      summary: 'Released amount_out_of_range quarantine on conversion 1024',
      metadata: { conversion_id: '1024', flag_reason: 'amount_out_of_range' },
    }),
    entry(1025),
    entry(1026),
    entry(1027),
    entry(1028),
  ];
  const rows: BackfillRow[] = [
    order(1001),
    order(1002, { conversion_status: 'pending' }),
    order(1003, {
      conversion_status: 'rejected',
      flag_reason: 'predates_mint',
    }),
    order(1004, {
      hold_release: { at: AFTER, by: OPS, reason: 'unmatched_attribution' },
    }),
    order(1005, { conversion_status: 'quarantined' }),
    order(1006),
    order(1007),
    order(1008),
    order(1009),
    order(1011),
    order(1011, { _id: 'row-1011-b' }),
    order(1012, { flag_reason: 'missing_merchant_id' }),
    order(1013, { conversion_status: 'processing' }),
    order(1014, { programme_cashback_held_at: BEFORE }),
    order(1015, { hold_release: null }),
    order(1016),
    order(1017),
    order(1018, { user_id: null, aff_sub1: 'user_id:guest' }),
    order(1019, { user_id: ERASED }),
    order(1020, { user_id: GONE }),
    order(1021, {
      user_id: undefined,
      aff_sub1: `user_id:${MEMBER.toUpperCase()}`,
    }),
    order(1022, { source: 'optimise', conversion_status: 'pending' }),
    order(1023),
    order(1024, { flag_reason: 'amount_out_of_range' }),
    order(1025, { user_id: LEAVING }),
    // A member id that is not an ObjectId cannot be looked up, and an
    // `aff_sub1` naming a live member does not stand in for it: the ingest
    // takes any non-empty `user_id` as the member.
    order(1026, { user_id: 'legacy-42', aff_sub1: `user_id:${MEMBER}` }),
    // The server computed a saved #3106 lock (a number at or above 0).
    order(1027, { saved_cashback_lock: true }),
    // Legacy paid is approved.
    order(1028, { conversion_status: 'paid' }),
    // No entry: released by the pull before receipts existed. Counted only.
    order(2001, { flag_reason: 'predates_mint' }),
    // No entry, and held or already receipted: not counted.
    order(2002, { conversion_status: 'quarantined' }),
    order(2003, {
      hold_release: { at: AFTER, by: OPS, reason: 'unmatched_attribution' },
    }),
  ];
  const accounts: Record<string, MemberState> = {
    [MEMBER]: 'live',
    [ERASED]: 'erased',
    [LEAVING]: 'deletion_pending',
  };
  return { entries, rows, accounts };
}

function memoryStore(
  data: ReturnType<typeof seed>,
  overrides: Partial<HoldReleaseBackfillStore> = {},
) {
  const written: ReceiptWrite[] = [];
  const store: HoldReleaseBackfillStore = {
    releaseEntries: async () => data.entries,
    rowsFor: async (ids) =>
      data.rows.filter((row) => ids.includes(row.conversion_id as number)),
    memberStates: async (ids) =>
      new Map(
        ids
          .filter((id) => data.accounts[id] !== undefined)
          .map((id) => [id, data.accounts[id]] as const),
      ),
    releasedWithoutReceiptIds: async () =>
      data.rows
        .filter(
          (row) =>
            row.conversion_status !== 'quarantined' &&
            isReleasableQuarantineReason(row.flag_reason) &&
            row.hold_release === undefined,
        )
        .map((row) => row.conversion_id),
    writeReceipt: async (write) => {
      written.push(write);
      const row = data.rows.find((candidate) => candidate._id === write.rowId);
      if (
        !row ||
        row.conversion_status !== write.status ||
        row.flag_reason !== write.receipt.reason ||
        row.hold_release !== undefined ||
        row.programme_cashback_held_at !== undefined
      ) {
        return false;
      }
      row.hold_release = { ...write.receipt };
      return true;
    },
    openHoldsWithBackfilledReceipt: async () => 0,
    receiptsDatedBeforeCutoff: async () =>
      data.rows.filter((row) => {
        const receipt = row.hold_release as { at?: unknown } | null | undefined;
        return (
          receipt?.at instanceof Date &&
          receipt.at.getTime() < RECEIPTS_WRITTEN_FROM.getTime()
        );
      }).length,
    ...overrides,
  };
  return { store, written };
}

const DRY_CASES = {
  receipt_to_write: 7,
  order_missing: 2,
  order_ambiguous: 1,
  already_has_receipt: 1,
  re_held: 1,
  several_entries: 1,
  missing_time: 1,
  missing_actor: 2,
  entry_after_receipts: 2,
  state_mismatch: 6,
  no_member: 2,
  member_account_missing: 1,
  member_erased: 1,
  member_deletion_pending: 1,
};

const DRY_MISMATCH = {
  reason_unreadable: 1,
  reason_not_releasable: 1,
  reason_differs: 1,
  status_not_pending_or_final: 1,
  receipt_malformed: 1,
  programme_hold: 1,
};

describe('runHoldReleaseBackfill (#3108 item 2)', () => {
  it('given one order per case > then the dry run counts each case and writes nothing', async () => {
    const { store, written } = memoryStore(seed());

    const report = await runHoldReleaseBackfill(store, { apply: false });

    expect(RECEIPTS_WRITTEN_FROM.toISOString()).toBe(
      '2026-10-26T04:15:18.000Z',
    );
    expect(report).toEqual({
      mode: 'dry-run',
      receipts_written_from: RECEIPTS_WRITTEN_FROM.toISOString(),
      entries_read: 31,
      orders: 29,
      cases: DRY_CASES,
      state_mismatch_by_cause: DRY_MISMATCH,
      receipt_to_write_by_status: { pending: 2, approved: 4, rejected: 1 },
      receipt_to_write_approved_without_lock: 3,
      receipt_to_write_pending_non_involve: 1,
      released_without_entry: 1,
      receipts_dated_before_cutoff: 0,
      open_holds_with_backfilled_receipt: 0,
      writes: null,
    });
    expect(written).toEqual([]);
  });

  it('given an apply > then it counts the same cases, writes the receipts a live release would write, and a second apply writes 0', async () => {
    const { store, written } = memoryStore(seed());

    const applied = await runHoldReleaseBackfill(store, { apply: true });

    expect(applied.mode).toBe('apply');
    expect(applied.cases).toEqual(DRY_CASES);
    // Read before any write: 0 here, beside written: 7 (the #4763 review L1).
    expect(applied.receipts_dated_before_cutoff).toBe(0);
    expect(applied.writes).toEqual({
      written: 7,
      changed_since_read: 0,
      failed: 0,
      failed_by_error: {},
    });
    const unmatched = { at: BEFORE, by: OPS, reason: 'unmatched_attribution' };
    expect(written).toEqual([
      { rowId: 'row-1001', status: 'approved', receipt: unmatched },
      {
        rowId: 'row-1002',
        status: 'pending',
        receipt: { at: OLD, by: 'admin-7', reason: 'unmatched_attribution' },
      },
      {
        rowId: 'row-1003',
        status: 'rejected',
        receipt: { at: BEFORE, by: OPS, reason: 'predates_mint' },
      },
      { rowId: 'row-1021', status: 'approved', receipt: unmatched },
      { rowId: 'row-1022', status: 'pending', receipt: unmatched },
      { rowId: 'row-1027', status: 'approved', receipt: unmatched },
      { rowId: 'row-1028', status: 'paid', receipt: unmatched },
    ]);

    const again = await runHoldReleaseBackfill(store, { apply: true });

    expect(again.writes).toEqual({
      written: 0,
      changed_since_read: 0,
      failed: 0,
      failed_by_error: {},
    });
    expect(again.cases).toEqual({
      ...DRY_CASES,
      receipt_to_write: 0,
      already_has_receipt: 8,
    });
    expect(again.receipt_to_write_by_status).toEqual({
      pending: 0,
      approved: 0,
      rejected: 0,
    });
    expect(again.receipt_to_write_approved_without_lock).toBe(0);
    expect(again.receipt_to_write_pending_non_involve).toBe(0);
    // Read before the second run writes: the seven receipts the first wrote.
    expect(again.receipts_dated_before_cutoff).toBe(7);
    expect(written).toHaveLength(7);
  });

  it('given an order that changed after the read, or a write that fails > then each is counted and the run goes on', async () => {
    let calls = 0;
    const { store } = memoryStore(seed(), {
      writeReceipt: async () => {
        calls += 1;
        if (calls === 1) return false;
        if (calls === 2) throw new Error('write failed');
        return true;
      },
    });

    const report = await runHoldReleaseBackfill(store, { apply: true });

    expect(report.writes).toEqual({
      written: 5,
      changed_since_read: 1,
      failed: 1,
      failed_by_error: { Error: 1 },
    });
    expect(calls).toBe(7);
  });

  it('given writes that fail with driver and system errors > then the report names each by error name and code, never by its message', async () => {
    let calls = 0;
    const { store } = memoryStore(seed(), {
      writeReceipt: async () => {
        calls += 1;
        if (calls === 1) {
          throw Object.assign(
            new Error(
              'E11000 duplicate key error dup key: { conversion_id: 1001 }',
            ),
            { name: 'MongoServerError', code: 11000 },
          );
        }
        if (calls === 2) {
          throw Object.assign(new Error('read ECONNRESET payout 120.00'), {
            code: 'ECONNRESET',
          });
        }
        if (calls === 3) {
          throw Object.assign(new Error('no'), {
            name: `Error for ${MEMBER}`,
            code: 'conversion 1003',
          });
        }
        return true;
      },
    });

    const report = await runHoldReleaseBackfill(store, { apply: true });
    const text = JSON.stringify(report);

    expect(report.writes).toEqual({
      written: 4,
      changed_since_read: 0,
      failed: 3,
      failed_by_error: {
        'MongoServerError:11000': 1,
        'Error:ECONNRESET': 1,
        Error: 1,
      },
    });
    for (const secret of [
      '1001',
      '1003',
      '120.00',
      'duplicate',
      'conversion',
      MEMBER,
    ]) {
      expect(text).not.toContain(secret);
    }
  });

  it('given any run > then the report names no order, member, actor or amount', async () => {
    const { store } = memoryStore(seed());

    const report = await runHoldReleaseBackfill(store, { apply: true });
    const text = JSON.stringify(report);

    expect(report.cases.receipt_to_write).toBe(7);
    for (const secret of [
      '1001',
      '1022',
      '1028',
      '2001',
      MEMBER,
      ERASED,
      LEAVING,
      'legacy-42',
      OPS,
      'admin-7',
      'row-',
    ]) {
      expect(text).not.toContain(secret);
    }
  });

  it('given a held order that carries a backfilled receipt > then the report carries the count', async () => {
    const { store } = memoryStore(seed(), {
      openHoldsWithBackfilledReceipt: async () => 2,
    });

    const report = await runHoldReleaseBackfill(store, { apply: false });

    expect(report.open_holds_with_backfilled_receipt).toBe(2);
  });
});

describe('parseHoldReleaseBackfillArgs (#3108 item 2)', () => {
  it('given no flag > then it is a dry run; given --apply > then it applies; and --dry-run always wins', () => {
    expect(parseHoldReleaseBackfillArgs([])).toEqual({
      apply: false,
      confirmTarget: undefined,
    });
    expect(
      parseHoldReleaseBackfillArgs([
        '--apply',
        '--confirm-target=db.internal:27017/gogocash',
      ]),
    ).toEqual({ apply: true, confirmTarget: 'db.internal:27017/gogocash' });
    expect(parseHoldReleaseBackfillArgs(['--apply', '--dry-run'])).toEqual({
      apply: false,
      confirmTarget: undefined,
    });
  });

  it('given an unknown argument > then it refuses before anything runs', () => {
    expect(() => parseHoldReleaseBackfillArgs(['--apply', '--yes'])).toThrow(
      'Unknown argument: --yes',
    );
  });
});

describe('receiptWriteFilter (#3108 item 2)', () => {
  it('given a planned receipt > then the write lands only on that order, still as read, with no receipt and no programme hold', () => {
    const write: ReceiptWrite = {
      rowId: 'row-1001',
      status: 'approved',
      receipt: { at: BEFORE, by: OPS, reason: 'unmatched_attribution' },
    };

    expect(receiptWriteFilter(write)).toEqual({
      _id: 'row-1001',
      conversion_status: 'approved',
      flag_reason: 'unmatched_attribution',
      hold_release: { $exists: false },
      programme_cashback_held_at: { $exists: false },
    });
  });
});
