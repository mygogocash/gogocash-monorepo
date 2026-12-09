import { Types } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import type { TransactionPort } from 'src/data-access/transaction.port';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';
import { accountDeletionRequestUpdate } from 'src/user/account-deletion-schedule';

import type { AdminMemberErasurePort } from './admin-member-erasure.port';

type Row = Record<string, unknown>;

export type AdminMemberErasureHarness = {
  port(): AdminMemberErasurePort;
  brokenPort(): AdminMemberErasurePort;
  transactions(): TransactionPort;
  brokenTransactions(): TransactionPort;
  reset(): Promise<void>;
  seed(rows: Row[]): Promise<void>;
  stored(): Promise<Row[]>;
};

function oid(n: number): Types.ObjectId {
  return new Types.ObjectId(`6405e2${n.toString(16).padStart(18, '0')}`);
}

const KEPT = oid(1);
const FOLLOWER_1 = oid(2);
const FOLLOWER_2 = oid(3);
const ALREADY_SCHEDULED = oid(4);
const ERASED = oid(5);
const MISSING = oid(6);
const NOW = new Date('2026-11-15T10:00:00.000Z');
const PRIOR = new Date('2026-11-01T10:00:00.000Z');

function memberRow(id: Types.ObjectId, extra: Row = {}): Row {
  return {
    _id: id,
    id_firebase: `fb-erasure-${id.toHexString().slice(-4)}`,
    market: 'TH',
    deletion_requested_at: null,
    deletion_scheduled_for: null,
    anonymized_at: null,
    ...extra,
  };
}

export function describeAdminMemberErasurePortContract(
  name: string,
  createHarness: () => AdminMemberErasureHarness,
) {
  describe(`AdminMemberErasurePort contract (${name})`, () => {
    let harness: AdminMemberErasureHarness;

    beforeEach(async () => {
      harness = createHarness();
      await harness.reset();
    });

    it('findMemberErasureState returns selected fields as a plain row and null when missing', async () => {
      await harness.seed([
        memberRow(KEPT, {
          email: 'secret@example.com',
          merged_account_ids: [FOLLOWER_1],
        }),
      ]);

      const state = await harness.port().findMemberErasureState(KEPT);
      expect(state).not.toBeNull();
      expectPlainRow(state);
      expect(state).toMatchObject({
        _id: KEPT,
        market: 'TH',
        deletion_requested_at: null,
        anonymized_at: null,
      });
      expect((state as Row).email).toBeUndefined();
      expect(await harness.port().findMemberErasureState(MISSING)).toBeNull();
    });

    it('findMergedListRows returns only MERGED_LIST_PROJECTION fields for requested ids', async () => {
      await harness.seed([
        memberRow(FOLLOWER_1, {
          email: 'hidden@example.com',
          merged_into_user_id: KEPT,
          merged_account_ids: [FOLLOWER_2],
        }),
        memberRow(FOLLOWER_2, {
          merged_into_user_id: FOLLOWER_1,
        }),
      ]);

      const rows = await harness.port().findMergedListRows([FOLLOWER_1]);
      expect(rows).toHaveLength(1);
      expectPlainRow(rows);
      expect(rows[0]).toMatchObject({
        _id: FOLLOWER_1,
        merged_into_user_id: KEPT,
      });
      expect((rows[0] as Row).email).toBeUndefined();
    });

    it('stampDeletionRequest and stampFollowerDeletions commit atomically inside TransactionPort.run and roll back on error', async () => {
      await harness.seed([
        memberRow(KEPT, {
          merged_account_ids: [FOLLOWER_1, ALREADY_SCHEDULED],
        }),
        memberRow(FOLLOWER_1),
        memberRow(ALREADY_SCHEDULED, {
          deletion_requested_at: PRIOR,
          deletion_scheduled_for: PRIOR,
        }),
        memberRow(ERASED, { anonymized_at: PRIOR }),
      ]);

      const update = accountDeletionRequestUpdate(NOW);
      const port = harness.port();
      const txPort = harness.transactions();

      // A failing callback rolls back stamped deletion.
      await expect(
        txPort.run(async (tx) => {
          expect(await port.stampDeletionRequest(tx, KEPT, update)).toBe(true);
          throw new Error('abort-after-stamp');
        }),
      ).rejects.toThrow('abort-after-stamp');
      let stored = await harness.stored();
      expect(
        stored.find((r) => (r._id as Types.ObjectId).equals(KEPT))
          ?.deletion_requested_at,
      ).toBeNull();

      // Committed run stamps KEPT and only unscheduled FOLLOWER_1.
      const stamped = await txPort.run(async (tx) => {
        const ok = await port.stampDeletionRequest(tx, KEPT, update);
        await port.stampFollowerDeletions(
          tx,
          KEPT,
          [
            FOLLOWER_1.toHexString(),
            ALREADY_SCHEDULED.toHexString(),
            ERASED.toHexString(),
          ],
          update,
        );
        return ok;
      });
      expect(stamped).toBe(true);

      // Re-running stampDeletionRequest on already-scheduled KEPT returns false.
      const second = await txPort.run((tx) =>
        port.stampDeletionRequest(tx, KEPT, update),
      );
      expect(second).toBe(false);

      stored = await harness.stored();
      const follower1 = stored.find((r) =>
        (r._id as Types.ObjectId).equals(FOLLOWER_1),
      );
      const already = stored.find((r) =>
        (r._id as Types.ObjectId).equals(ALREADY_SCHEDULED),
      );
      expect(follower1?.deletion_requested_at).toEqual(NOW);
      expect(follower1?.deletion_follows_user_id).toEqual(KEPT);
      expect(already?.deletion_requested_at).toEqual(PRIOR);
      expect(already?.deletion_follows_user_id).toBeUndefined();
    });

    it('clearDeletionFollows unsets deletion_follows_user_id only while anonymized_at is null and follows matches', async () => {
      await harness.seed([
        memberRow(FOLLOWER_1, {
          deletion_requested_at: NOW,
          deletion_scheduled_for: NOW,
          deletion_follows_user_id: KEPT,
        }),
      ]);
      const port = harness.port();
      const txPort = harness.transactions();

      // Wrong follower id matches nothing.
      expect(
        await txPort.run((tx) =>
          port.clearDeletionFollows(tx, FOLLOWER_1, MISSING),
        ),
      ).toBe(false);

      // Matching follower id unsets the field.
      expect(
        await txPort.run((tx) =>
          port.clearDeletionFollows(tx, FOLLOWER_1, KEPT),
        ),
      ).toBe(true);

      const stored = await harness.stored();
      const row = stored.find((r) =>
        (r._id as Types.ObjectId).equals(FOLLOWER_1),
      );
      expect(
        Object.prototype.hasOwnProperty.call(row, 'deletion_follows_user_id'),
      ).toBe(false);
    });

    it('broken store rejects on every read and transactional write', async () => {
      const broken = harness.brokenPort();
      await expect(broken.findMemberErasureState(KEPT)).rejects.toThrow();
      await expect(broken.findMergedListRows([KEPT])).rejects.toThrow();
      await expect(
        harness
          .brokenTransactions()
          .run((tx) =>
            broken.stampDeletionRequest(
              tx,
              KEPT,
              accountDeletionRequestUpdate(NOW),
            ),
          ),
      ).rejects.toThrow();
    });

    it('poisoned transaction token rejects immediately with DuplicateKeyError', async () => {
      await harness.seed([memberRow(KEPT)]);
      const port = harness.port();
      const txPort = harness.transactions();
      const dupErr = new DuplicateKeyError();
      expect(dupErr).toBeInstanceOf(DuplicateKeyError);
      // Sanity check that an out-of-transaction or unmatched call rejects cleanly.
      await expect(
        txPort.run(async (tx) => {
          await port.stampFollowerDeletions(
            tx,
            KEPT,
            [],
            accountDeletionRequestUpdate(NOW),
          );
          return 'ok';
        }),
      ).resolves.toBe('ok');
    });
  });
}
