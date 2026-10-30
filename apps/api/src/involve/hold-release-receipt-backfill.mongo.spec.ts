import { MongoClient, ObjectId, type Db } from 'mongodb';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';

import { holdReleaseOf } from './hold-release-receipt';
import {
  mongoHoldReleaseBackfillStore,
  RECEIPTS_WRITTEN_FROM,
  RELEASE_AUDIT_ACTION,
  runHoldReleaseBackfill,
} from './hold-release-receipt-backfill';

// Opt-in: CI has no Mongo. The main thread runs it on a local mongo:7 with
//   QA_LOCAL_MONGO_URI=mongodb://127.0.0.1:27017/?directConnection=true
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const suite = baseMongoUri ? describe : describe.skip;

const OPS = 'ops@gogocash.co';
const BEFORE = new Date('2026-10-20T03:00:00.000Z');
const OLD = new Date('2026-09-02T03:00:00.000Z');
const AFTER = new Date('2026-10-26T05:00:00.000Z');
const STAMP = new Date('2026-10-01T00:00:00.000Z');

const DRY_CASES = {
  receipt_to_write: 5,
  order_missing: 1,
  order_ambiguous: 0,
  already_has_receipt: 1,
  re_held: 1,
  several_entries: 1,
  missing_time: 0,
  missing_actor: 1,
  entry_after_receipts: 2,
  state_mismatch: 3,
  no_member: 0,
  member_account_missing: 1,
  member_erased: 1,
  member_deletion_pending: 1,
};

const DRY_MISMATCH = {
  reason_unreadable: 0,
  reason_not_releasable: 1,
  reason_differs: 1,
  status_not_pending_or_final: 0,
  receipt_malformed: 1,
  programme_hold: 0,
};

suite(
  'hold-release receipt backfill against a real Mongo (#3108 item 2)',
  () => {
    let client: MongoClient;
    let db: Db;
    const member = new ObjectId();
    const erased = new ObjectId();
    const leaving = new ObjectId();
    // Never inserted: an order whose member has no account.
    const gone = new ObjectId();

    const entry = (id: string, overrides: Record<string, unknown> = {}) => ({
      occurred_at: BEFORE,
      actor_type: 'admin',
      actor_id: 'admin-1',
      actor_label: OPS,
      action: RELEASE_AUDIT_ACTION,
      entity_type: 'conversion',
      entity_id: id,
      summary: `Released unmatched_attribution quarantine on conversion ${id}`,
      metadata: {
        conversion_id: id,
        flag_reason: 'unmatched_attribution',
        before: { payout: '120.00', currency: 'THB' },
      },
      ...overrides,
    });

    const order = (id: number, overrides: Record<string, unknown> = {}) => ({
      _id: new ObjectId(),
      conversion_id: id,
      source: 'involve',
      conversion_status: 'approved',
      flag_reason: 'unmatched_attribution',
      flagged: false,
      user_id: member,
      payout: 120,
      currency: 'THB',
      raw: {
        original_conversion_status: 'approved',
        released_at: '2026-10-20T02:59:59.000Z',
        released_by: OPS,
      },
      createdAt: STAMP,
      updatedAt: STAMP,
      ...overrides,
    });

    // JSON form: ObjectIds and Dates compare as text.
    const snapshot = async () =>
      JSON.parse(
        JSON.stringify(
          await db
            .collection('conversions')
            .find({})
            .sort({ conversion_id: 1 })
            .toArray(),
        ),
      ) as Record<string, unknown>[];

    beforeAll(async () => {
      client = new MongoClient(
        localMongoDatabaseUri(
          baseMongoUri!,
          `hold_release_backfill_${process.pid}_${Date.now()}`,
        ),
      );
      await client.connect();
      db = client.db();
    });

    afterAll(async () => {
      await db?.dropDatabase();
      await client?.close();
    });

    beforeEach(async () => {
      await db.dropDatabase();
      await db.collection('users').insertMany([
        { _id: member, anonymized_at: null, deletion_requested_at: null },
        // Erased after a deletion request: erased wins.
        {
          _id: erased,
          anonymized_at: new Date('2026-10-10T00:00:00.000Z'),
          deletion_requested_at: new Date('2026-09-10T00:00:00.000Z'),
        },
        {
          _id: leaving,
          anonymized_at: null,
          deletion_requested_at: new Date('2026-10-28T00:00:00.000Z'),
        },
      ]);
      await db.collection('admin_activity_events').insertMany([
        entry('3001'),
        entry('3002', {
          occurred_at: OLD,
          actor_label: '',
          actor_id: 'admin-7',
          metadata: { conversion_id: '3002' },
        }),
        entry('3003', {
          summary: 'Released predates_mint quarantine on conversion 3003',
          metadata: { conversion_id: '3003', flag_reason: 'predates_mint' },
        }),
        entry('3004'),
        entry('3004', { occurred_at: AFTER }),
        entry('3005'),
        entry('3006'),
        entry('3006', { occurred_at: OLD }),
        entry('3007', { actor_label: '', actor_id: '' }),
        entry('3009', { occurred_at: AFTER }),
        entry('3010'),
        entry('3012'),
        entry('3015'),
        entry('3019'),
        entry('3030'),
        entry('3031'),
        entry('3033'),
        // Exactly at the cut-off, to the millisecond.
        entry('3034', { occurred_at: RECEIPTS_WRITTEN_FROM }),
        entry('3035', {
          summary: 'Released amount_out_of_range quarantine on conversion 3035',
          metadata: {
            conversion_id: '3035',
            flag_reason: 'amount_out_of_range',
          },
        }),
        entry('3036'),
        // A refused release is another action: never read as a release.
        entry('3001', { action: 'conversion.quarantine_release_refused' }),
      ]);
      await db.collection('conversions').insertMany([
        order(3001),
        order(3002, { source: 'optimise', conversion_status: 'pending' }),
        order(3003, {
          conversion_status: 'rejected',
          flag_reason: 'predates_mint',
        }),
        order(3004, {
          hold_release: { at: AFTER, by: OPS, reason: 'unmatched_attribution' },
        }),
        order(3005, { conversion_status: 'quarantined', flagged: true }),
        order(3006),
        order(3007),
        order(3009),
        order(3012, { flag_reason: 'missing_merchant_id' }),
        order(3015, { hold_release: null }),
        order(3019, { user_id: erased }),
        // #3106 saved locks: 0 counts as a lock, -1 does not.
        order(3030, { locked_cashback: 0 }),
        order(3031, { locked_cashback: -1 }),
        order(3033, { user_id: leaving }),
        order(3034),
        order(3035, { flag_reason: 'amount_out_of_range' }),
        order(3036, { user_id: gone }),
        // Released by the pull before receipts existed: no entry, only counted.
        order(4001, {
          flag_reason: 'predates_mint',
          raw: { released_by: 'authoritative_pull' },
        }),
      ]);
    });

    it('given the seeded orders > then the dry run counts each case and changes nothing', async () => {
      const before = await snapshot();

      const report = await runHoldReleaseBackfill(
        mongoHoldReleaseBackfillStore(db),
        { apply: false },
      );

      expect(report).toEqual({
        mode: 'dry-run',
        receipts_written_from: '2026-10-26T04:15:18.000Z',
        entries_read: 20,
        orders: 18,
        cases: DRY_CASES,
        state_mismatch_by_cause: DRY_MISMATCH,
        receipt_to_write_by_status: { pending: 1, approved: 3, rejected: 1 },
        receipt_to_write_approved_without_lock: 2,
        receipt_to_write_pending_non_involve: 1,
        released_without_entry: 1,
        receipts_dated_before_cutoff: 0,
        open_holds_with_backfilled_receipt: 0,
        writes: null,
      });
      expect(await snapshot()).toEqual(before);
    });

    it('given an apply > then it counts the same cases, writes the receipts a live release would write, changes nothing else, and a second apply writes 0', async () => {
      const before = await snapshot();

      const applied = await runHoldReleaseBackfill(
        mongoHoldReleaseBackfillStore(db),
        { apply: true },
      );

      expect(applied.cases).toEqual(DRY_CASES);
      // Read before any write: 0 here, beside written: 5 (the #4763 review L1).
      expect(applied.receipts_dated_before_cutoff).toBe(0);
      expect(applied.writes).toEqual({
        written: 5,
        changed_since_read: 0,
        failed: 0,
        failed_by_error: {},
      });
      const expected: Record<number, { at: Date; by: string; reason: string }> =
        {
          3001: { at: BEFORE, by: OPS, reason: 'unmatched_attribution' },
          3002: { at: OLD, by: 'admin-7', reason: 'unmatched_attribution' },
          3003: { at: BEFORE, by: OPS, reason: 'predates_mint' },
          3030: { at: BEFORE, by: OPS, reason: 'unmatched_attribution' },
          3031: { at: BEFORE, by: OPS, reason: 'unmatched_attribution' },
        };
      const after = await snapshot();
      expect(after).toHaveLength(before.length);
      after.forEach((doc, index) => {
        const receipt = expected[doc.conversion_id as number];
        if (!receipt) {
          expect(doc).toEqual(before[index]);
          return;
        }
        expect(doc.hold_release).toEqual({
          at: receipt.at.toISOString(),
          by: receipt.by,
          reason: receipt.reason,
        });
        const { hold_release: _receipt, ...rest } = doc;
        expect(rest).toEqual(before[index]);
      });
      const stored = await db
        .collection('conversions')
        .find({ conversion_id: { $in: [3001, 3002, 3003, 3030, 3031] } })
        .toArray();
      expect(stored).toHaveLength(5);
      for (const doc of stored) {
        expect(doc.hold_release.at).toBeInstanceOf(Date);
        expect(Object.keys(doc.hold_release)).toEqual(['at', 'by', 'reason']);
        expect(holdReleaseOf(doc)).toEqual(expected[doc.conversion_id]);
      }

      const again = await runHoldReleaseBackfill(
        mongoHoldReleaseBackfillStore(db),
        { apply: true },
      );

      expect(again.writes).toEqual({
        written: 0,
        changed_since_read: 0,
        failed: 0,
        failed_by_error: {},
      });
      expect(again.cases).toEqual({
        ...DRY_CASES,
        receipt_to_write: 0,
        already_has_receipt: 6,
      });
      // Read before the second run writes: the five receipts the first wrote.
      expect(again.receipts_dated_before_cutoff).toBe(5);
      expect(await snapshot()).toEqual(after);
    });

    it('given an order that changed after the read > then the guarded write leaves it as it is', async () => {
      const store = mongoHoldReleaseBackfillStore(db);
      const conversions = db.collection('conversions');
      const receipt = { at: BEFORE, by: OPS, reason: 'unmatched_attribution' };

      // Unchanged: written once; a second write finds the receipt and stops.
      const first = await conversions.findOne({ conversion_id: 3001 });
      await expect(
        store.writeReceipt({ rowId: first._id, status: 'approved', receipt }),
      ).resolves.toBe(true);
      await expect(
        store.writeReceipt({
          rowId: first._id,
          status: 'approved',
          receipt: { ...receipt, by: 'someone-else' },
        }),
      ).resolves.toBe(false);
      expect(
        (await conversions.findOne({ _id: first._id })).hold_release,
      ).toEqual(receipt);

      // A live release wrote its own receipt in the meantime: never overwritten.
      const released = await conversions.findOne({ conversion_id: 3003 });
      const liveReceipt = {
        at: AFTER,
        by: 'reviewer@gogocash.co',
        reason: 'predates_mint',
      };
      await conversions.updateOne(
        { _id: released._id },
        { $set: { hold_release: liveReceipt } },
      );
      await expect(
        store.writeReceipt({
          rowId: released._id,
          status: 'rejected',
          receipt: { at: BEFORE, by: OPS, reason: 'predates_mint' },
        }),
      ).resolves.toBe(false);
      expect(
        (await conversions.findOne({ _id: released._id })).hold_release,
      ).toEqual(liveReceipt);

      // A re-read held the order again: it gets no receipt.
      const held = await conversions.findOne({ conversion_id: 3002 });
      await conversions.updateOne(
        { _id: held._id },
        { $set: { conversion_status: 'quarantined' } },
      );
      await expect(
        store.writeReceipt({
          rowId: held._id,
          status: 'pending',
          receipt: { at: OLD, by: 'admin-7', reason: 'unmatched_attribution' },
        }),
      ).resolves.toBe(false);
      expect(
        (await conversions.findOne({ _id: held._id })).hold_release,
      ).toBeUndefined();
    });

    it('given more release entries than the limit > then it refuses to plan on a partial read', async () => {
      await expect(
        runHoldReleaseBackfill(
          mongoHoldReleaseBackfillStore(db, { entryLimit: 5 }),
          { apply: false },
        ),
      ).rejects.toThrow(
        'More than 5 release entries: refusing to plan on a partial read.',
      );
    });

    it('given a held order that carries a receipt dated before receipts existed > then the run reports it', async () => {
      await db.collection('conversions').insertOne(
        order(5001, {
          conversion_status: 'quarantined',
          hold_release: { at: OLD, by: OPS, reason: 'unmatched_attribution' },
        }),
      );

      const report = await runHoldReleaseBackfill(
        mongoHoldReleaseBackfillStore(db),
        { apply: false },
      );

      expect(report.open_holds_with_backfilled_receipt).toBe(1);
      // The rollback filter would remove it too: the founder sees it first.
      expect(report.receipts_dated_before_cutoff).toBe(1);
    });

    it('given a live member stored with neither deletion field > then the dry run reads the account as live', async () => {
      // An account stored before the fields existed and not rewritten since:
      // neither `anonymized_at` nor `deletion_requested_at` is present.
      const bare = new ObjectId();
      await db.collection('users').insertOne({ _id: bare });
      await db.collection('admin_activity_events').insertOne(entry('3037'));
      await db
        .collection('conversions')
        .insertOne(order(3037, { user_id: bare }));

      const report = await runHoldReleaseBackfill(
        mongoHoldReleaseBackfillStore(db),
        { apply: false },
      );

      expect(report.cases).toEqual({
        ...DRY_CASES,
        receipt_to_write: DRY_CASES.receipt_to_write + 1,
      });
    });

    it('given an apply > then every command carries maxTimeMS and no read asks for an amount, raw or the audit before and after', async () => {
      const monitored = new MongoClient(
        localMongoDatabaseUri(baseMongoUri!, db.databaseName),
        { monitorCommands: true },
      );
      const commands: Record<string, unknown>[] = [];
      monitored.on('commandStarted', (event) => {
        if (['find', 'update', 'aggregate'].includes(event.commandName)) {
          commands.push(event.command as Record<string, unknown>);
        }
      });
      await monitored.connect();
      try {
        await runHoldReleaseBackfill(
          mongoHoldReleaseBackfillStore(monitored.db()),
          { apply: true },
        );
      } finally {
        await monitored.close();
      }

      expect(commands.length).toBeGreaterThan(0);
      for (const command of commands) {
        expect(command.maxTimeMS).toBe(30_000);
        expect(JSON.stringify(command.projection ?? {})).not.toMatch(
          /payout|currency|sale_amount|raw|before|after/,
        );
        // The saved lock is read as a computed yes or no, never as an amount.
        expect(
          (command.projection as Record<string, unknown> | undefined)
            ?.locked_cashback,
        ).toBeUndefined();
      }
    });
  },
);
