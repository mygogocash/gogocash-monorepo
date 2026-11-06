import { Types } from 'mongoose';

import { conversionLifecyclePayloadHash } from 'src/quest-task-engine/conversion-lifecycle.service';
import { mergedConversionAttribution } from 'src/withdraw/conversion-user-id.util';
import { MEMBER_MERGE_COLLECTION_INVENTORY } from './member-merge-collection-inventory';
import {
  MEMBER_MERGE_MOVERS,
  memberMergeFieldsWithoutMover,
} from './member-merge-movers';
import {
  MEMBER_MERGE_MOVED_IDS_CAP,
  MEMBER_MERGE_RECORD_MOVERS,
  MEMBER_MERGE_TRAIL_COLLECTIONS,
  MemberMergeTrail,
  memberMergeConversionPatch,
  memberMergeConversionUnchanged,
  memberMergeKeptValueFor,
  memberMergeLedgerMismatch,
  memberMergeMethodPlan,
  memberMergeNetPoints,
  type MemberMergeLedger,
} from './member-merge-record-movers';

/**
 * #4336 slice B2: the pure rules of the movers for the inventory's
 * `move:B2` rows. The moves themselves, on a real replica set with
 * concurrency and retries, are `member-merge-record-movers.mongo.integration.spec.ts`.
 */
const KEPT = new Types.ObjectId('64b000000000000000000001');
const CLOSED = new Types.ObjectId('64b000000000000000000002');

const fieldsOf = (slice: 'B2' | 'C') =>
  MEMBER_MERGE_COLLECTION_INVENTORY.filter(
    (row) => row.disposition === 'move' && row.slice === slice,
  ).map((row) => row.field);
/** #4336 slice C movers: the one move:C row built so far. */
const PUSH_DEVICES =
  'notification/schemas/push-device.schema.ts::PushDevice.user_id';
/** The move:C rows still waiting on a founder decision (consent, identities, GoGoPass). */
const waitingOnDecisions = () =>
  fieldsOf('C').filter((field) => field !== PUSH_DEVICES);

describe('member merge record movers (#4336 slice B2)', () => {
  describe('which fields they cover', () => {
    it('cover every move:B2 row of the inventory and the push devices, each once', () => {
      const covered = MEMBER_MERGE_RECORD_MOVERS.flatMap(
        (mover) => mover.fields,
      );
      expect([...covered].sort()).toEqual(
        [...fieldsOf('B2'), PUSH_DEVICES].sort(),
      );
      expect(new Set(covered).size).toBe(covered.length);
    });

    it('are the merge movers, so only the move:C rows still have none and the write stays 501', () => {
      expect(MEMBER_MERGE_MOVERS).toBe(MEMBER_MERGE_RECORD_MOVERS);
      expect(memberMergeFieldsWithoutMover(MEMBER_MERGE_MOVERS)).toEqual(
        waitingOnDecisions(),
      );
      // Memberships, pilot slots, consent and sign-in identities.
      expect(waitingOnDecisions()).toHaveLength(4);
    });

    it('report each moved figure from one mover only', () => {
      // The frame aborts a merge when two movers report one key (#5199 L5);
      // these are the keys slice B2 owns.
      expect(
        MEMBER_MERGE_RECORD_MOVERS.map((mover) => mover.fields.length),
      ).toEqual([4, 1, 2, 1, 1, 1, 1, 1]);
    });
  });

  describe('the trail of what moved and what was left (privacy review M-P1)', () => {
    it('counts every collection, 0 included, and lists ids as strings', () => {
      const trail = new MemberMergeTrail();
      const a = new Types.ObjectId();
      trail.moved('friends', [a, 'cafe']);
      trail.left('withdrawmethods', 2);
      const audit = trail.audit();
      expect(Object.keys(audit.moved)).toEqual([
        ...MEMBER_MERGE_TRAIL_COLLECTIONS,
      ]);
      expect(audit.moved.friends).toBe(2);
      expect(audit.moved.conversions).toBe(0);
      expect(audit.left.withdrawmethods).toBe(2);
      expect(trail.movedIds().friends).toEqual([a.toHexString(), 'cafe']);
      expect(trail.movedIds().points).toEqual([]);
      expect(trail.truncated()).toEqual([]);
    });

    it('lists at most the cap of ids a collection, keeps the count exact, and names the cut collection', () => {
      const trail = new MemberMergeTrail();
      const ids = Array.from(
        { length: MEMBER_MERGE_MOVED_IDS_CAP + 3 },
        (_, index) => `id-${index}`,
      );
      trail.moved('conversions', ids.slice(0, 10));
      trail.moved('conversions', ids.slice(10));
      expect(trail.audit().moved.conversions).toBe(ids.length);
      expect(trail.movedIds().conversions).toHaveLength(
        MEMBER_MERGE_MOVED_IDS_CAP,
      );
      expect(trail.movedIds().conversions[0]).toBe('id-0');
      expect(trail.truncated()).toEqual(['conversions']);
    });

    it('a list exactly at the cap is not cut', () => {
      const trail = new MemberMergeTrail();
      trail.moved(
        'points',
        Array.from({ length: MEMBER_MERGE_MOVED_IDS_CAP }, (_, i) => i),
      );
      expect(trail.truncated()).toEqual([]);
    });
  });

  describe('the stored id form is kept', () => {
    it('a string id gets the kept hex string, anything else the kept ObjectId', () => {
      expect(memberMergeKeptValueFor(CLOSED.toHexString(), KEPT)).toBe(
        KEPT.toHexString(),
      );
      expect(memberMergeKeptValueFor(CLOSED, KEPT)).toBe(KEPT);
      expect(memberMergeKeptValueFor(undefined, KEPT)).toBe(KEPT);
    });
  });

  describe('payout methods (AC 8)', () => {
    const method = (account: string, isDefault?: boolean) => ({
      _id: new Types.ObjectId(),
      account_no: account,
      ...(isDefault === undefined ? {} : { is_default: isDefault }),
    });

    it("keeps the kept account's default: the closed default moves as not default", () => {
      const keptDefault = method('111', true);
      const closedDefault = method('222', true);
      const plan = memberMergeMethodPlan([keptDefault], [closedDefault]);
      expect(plan.move).toEqual([{ row: closedDefault, isDefault: false }]);
      expect(plan.left).toEqual([]);
    });

    it('with no default on the kept account, the closed default stays a default; a second one does not', () => {
      const first = method('222', true);
      const second = method('333', true);
      const plan = memberMergeMethodPlan(
        [method('111', false)],
        [first, second],
      );
      expect(plan.move).toEqual([
        { row: first },
        { row: second, isDefault: false },
      ]);
    });

    it('leaves a bank account both accounts saved on the closed account (not copied twice)', () => {
      const shared = method(' 111 ');
      const own = method('444');
      const plan = memberMergeMethodPlan([method('111', true)], [shared, own]);
      expect(plan.left).toEqual([shared]);
      expect(plan.move).toEqual([{ row: own }]);
    });

    it('a method with no account number still moves', () => {
      const blank = method('');
      expect(memberMergeMethodPlan([method('')], [blank]).move).toEqual([
        { row: blank },
      ]);
    });
  });

  describe('a conversion (AC 7, #5196 contract items 2 and 6)', () => {
    const base = {
      _id: new Types.ObjectId(),
      source: 'involve',
      provider_account: 'acct-1',
      provider_conversion_id: 'conv-1',
      conversion_status: 'approved',
      offer_id: 10,
      merchant_id: 20,
      datetime_conversion: new Date('2026-10-20T03:00:00.000Z'),
      currency: 'THB',
      sale_amount: 1000,
      payout: 37.5,
    };

    it('an ObjectId owner: both owner fields and the pin, as mergedConversionAttribution', () => {
      const row = {
        ...base,
        user_id: CLOSED,
        aff_sub1: `user_id:${CLOSED.toHexString()}`,
      };
      const { set } = memberMergeConversionPatch(row, CLOSED, KEPT);
      expect(set).toEqual({
        ...mergedConversionAttribution(row, CLOSED, KEPT),
      });
      expect(set.user_id).toBe(KEPT);
      expect(set.aff_sub1).toBe(`user_id:${KEPT.toHexString()}`);
      expect(set.merged_from_user_id).toBe(CLOSED);
    });

    it('a string owner (#2867) stays a string', () => {
      const row = { ...base, user_id: CLOSED.toHexString() };
      expect(memberMergeConversionPatch(row, CLOSED, KEPT).set).toEqual({
        user_id: KEPT.toHexString(),
        merged_from_user_id: CLOSED,
      });
    });

    it('an aff_sub1-only row gets the kept owner in both fields', () => {
      const row = { ...base, aff_sub1: `user_id:${CLOSED.toHexString()}` };
      expect(memberMergeConversionPatch(row, CLOSED, KEPT).set).toEqual({
        user_id: KEPT,
        aff_sub1: `user_id:${KEPT.toHexString()}`,
        merged_from_user_id: CLOSED,
      });
    });

    it('keeps an existing pin', () => {
      const earlier = new Types.ObjectId();
      const row = { ...base, user_id: CLOSED, merged_from_user_id: earlier };
      expect(
        memberMergeConversionPatch(row, CLOSED, KEPT).set,
      ).not.toHaveProperty('merged_from_user_id');
    });

    it('recomputes the lifecycle hash for the kept owner, so a forwarded re-pull reads as a duplicate (L-e)', () => {
      const row = { ...base, user_id: CLOSED };
      const stored = {
        ...row,
        lifecycle_payload_hash: conversionLifecyclePayloadHash(row),
      };
      const { set, hashLeft } = memberMergeConversionPatch(
        stored,
        CLOSED,
        KEPT,
      );
      expect(hashLeft).toBe(false);
      // The re-pull of the same order after the merge: ingest forwards it to
      // the kept account (slice C) before the lifecycle compares hashes.
      const repull = {
        ...base,
        ...mergedConversionAttribution(row, CLOSED, KEPT),
      };
      expect(set.lifecycle_payload_hash).toBe(
        conversionLifecyclePayloadHash(repull),
      );
      expect(set.lifecycle_payload_hash).not.toBe(
        stored.lifecycle_payload_hash,
      );
    });

    it('leaves a lifecycle hash it cannot reproduce from the row', () => {
      const row = {
        ...base,
        user_id: CLOSED,
        lifecycle_payload_hash: 'f'.repeat(64),
      };
      const { set, hashLeft } = memberMergeConversionPatch(row, CLOSED, KEPT);
      expect(hashLeft).toBe(true);
      expect(set).not.toHaveProperty('lifecycle_payload_hash');
      expect(set.user_id).toBe(KEPT);
    });

    it('moves a row only while its owner, lifecycle version and hash are as read (review L1)', () => {
      const row = {
        ...base,
        user_id: CLOSED,
        lifecycle_transition_version: 3,
        lifecycle_payload_hash: 'a'.repeat(64),
      };
      expect(memberMergeConversionUnchanged(row)).toEqual({
        _id: base._id,
        user_id: CLOSED,
        aff_sub1: { $exists: false },
        lifecycle_transition_version: 3,
        lifecycle_payload_hash: 'a'.repeat(64),
      });
      expect(
        memberMergeConversionUnchanged({ _id: base._id, aff_sub1: 'x' }),
      ).toEqual({
        _id: base._id,
        user_id: { $exists: false },
        aff_sub1: 'x',
        lifecycle_transition_version: { $exists: false },
        lifecycle_payload_hash: { $exists: false },
      });
    });

    it('writes no hash on a row that has none', () => {
      const row = { ...base, user_id: CLOSED };
      expect(
        memberMergeConversionPatch(row, CLOSED, KEPT).set,
      ).not.toHaveProperty('lifecycle_payload_hash');
    });
  });

  describe('the ledger check (AC 6)', () => {
    const line = (rows: number, minor: number) => ({ rows, minor });
    const ledger = (
      closed: MemberMergeLedger,
      kept: MemberMergeLedger,
      both: MemberMergeLedger = {},
    ) => ({ closed, kept, both });

    const before = ledger(
      {
        'conversions|THB|objectId': line(2, 1_375_50),
        'conversions|USD|string': line(1, 10_23),
        'withdraws|THB|objectId': line(1, 500_00),
      },
      {
        'conversions|THB|objectId': line(1, 10_23),
        'walletadjustments|THB|objectId': line(1, -5_00),
      },
    );

    it('passes when the kept account holds what both held and the closed none', () => {
      const after = ledger(
        {},
        {
          'conversions|THB|objectId': line(3, 1_385_73),
          'conversions|USD|string': line(1, 10_23),
          'withdraws|THB|objectId': line(1, 500_00),
          'walletadjustments|THB|objectId': line(1, -5_00),
        },
      );
      expect(memberMergeLedgerMismatch(before, after)).toBeNull();
    });

    it('fails when the closed account still holds a money row', () => {
      const after = ledger(
        { 'withdraws|THB|objectId': line(1, 500_00) },
        {
          'conversions|THB|objectId': line(3, 1_385_73),
          'conversions|USD|string': line(1, 10_23),
          'walletadjustments|THB|objectId': line(1, -5_00),
        },
      );
      expect(memberMergeLedgerMismatch(before, after)).toMatch(
        /closed account still holds withdraws\|THB\|objectId/,
      );
    });

    it('fails when a total changed by one satang, or a row changed its stored form', () => {
      const short = ledger(
        {},
        {
          'conversions|THB|objectId': line(3, 1_385_72),
          'conversions|USD|string': line(1, 10_23),
          'withdraws|THB|objectId': line(1, 500_00),
          'walletadjustments|THB|objectId': line(1, -5_00),
        },
      );
      expect(memberMergeLedgerMismatch(before, short)).toMatch(/kept account/);
      const reformed = ledger(
        {},
        {
          'conversions|THB|objectId': line(3, 1_385_73),
          'conversions|USD|objectId': line(1, 10_23),
          'withdraws|THB|objectId': line(1, 500_00),
          'walletadjustments|THB|objectId': line(1, -5_00),
        },
      );
      expect(memberMergeLedgerMismatch(before, reformed)).toMatch(
        /kept account/,
      );
    });

    it('counts a row that named both accounts once, and fails if one still does after', () => {
      const withBoth = ledger(
        {},
        {},
        { 'conversions|THB|objectId': line(1, 1_00) },
      );
      expect(
        memberMergeLedgerMismatch(
          withBoth,
          ledger({}, { 'conversions|THB|objectId': line(1, 1_00) }),
        ),
      ).toBeNull();
      expect(memberMergeLedgerMismatch(withBoth, withBoth)).toMatch(
        /names both accounts/,
      );
    });
  });

  describe("this month's quest points (AC 9)", () => {
    it('adds, takes back, keeps whole points and never goes below 0', () => {
      expect(
        memberMergeNetPoints([
          { type: 'add', point: 120 },
          { type: 'remove', point: 20.5 },
          { type: 'add', point: 'bad' },
        ]),
      ).toBe(99);
      expect(memberMergeNetPoints([{ type: 'remove', point: 5 }])).toBe(0);
    });
  });
});
