import { Types } from 'mongoose';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { QuestReferralProgrammePort } from './quest-referral-programme.port';

/**
 * The behaviour every QuestReferralProgrammePort adapter keeps (#6403 Part 9d,
 * PR B). It runs on the real MongoDB adapter over a replica set
 * (`quest-referral-programme.port.contract.mongo.spec.ts`) and on the same
 * adapter over an in-memory collection stand-in
 * (`quest-referral-programme.port.contract.fake.spec.ts`).
 *
 * The read is the one the Part 9d recordings pin for the four provider
 * factories of `QuestTaskEngineModule`: no filter, no projection, no sort,
 * lean (every value as stored, no schema default), one read per call, and a
 * refused read rejects instead of answering nothing.
 */

type Row = Record<string, unknown>;

export type QuestReferralProgrammeHarness = {
  port(): QuestReferralProgrammePort;
  /** The collection refuses every read (code 2 on Mongo). */
  brokenPort(): QuestReferralProgrammePort;
  /** Expected error shape from `brokenPort()` (defaults to `{ code: 2 }`). */
  brokenErrorMatch?: Record<string, unknown>;
  reset(): Promise<void>;
  /** Stores the rows raw, in this order, with nothing cast. */
  seed(rows: Row[]): Promise<void>;
  /** Every stored row, raw, in stored order. */
  rows(): Promise<Row[]>;
};

function oid(n: number): Types.ObjectId {
  return new Types.ObjectId(n.toString(16).padStart(24, '0'));
}

const LINE = new Date('2026-10-01T03:00:00.000Z');
const OTHER_LINE = new Date('2026-11-15T03:00:00.000Z');

/** A record as the admin saves it: the four fields the factories read. */
function storedRecord(extra: Row = {}): Row {
  return {
    _id: oid(0x30),
    singleton_key: 'referral-programme',
    inviter_reward_percent: 20,
    friend_purchase_window_days: 30,
    referral_bonus_enabled: true,
    referral_bonus_paused: false,
    referral_v2_started_at: LINE,
    ...extra,
  };
}

/**
 * The two legacy rows of the Part 9d recording, step 14: no `singleton_key`,
 * the second stored has the lower `_id` and differs in all four fields.
 */
const FIRST_STORED: Row = {
  _id: oid(0x20),
  inviter_reward_percent: 20,
  friend_purchase_window_days: 30,
  referral_bonus_enabled: true,
  referral_bonus_paused: false,
  referral_v2_started_at: LINE,
};
const SECOND_STORED_LOWER_ID: Row = {
  _id: oid(0x10),
  inviter_reward_percent: 15,
  friend_purchase_window_days: 60,
  referral_bonus_enabled: false,
  referral_bonus_paused: true,
  referral_v2_started_at: OTHER_LINE,
};

export function describeQuestReferralProgrammePortContract(
  name: string,
  harness: () => QuestReferralProgrammeHarness,
) {
  describe(`QuestReferralProgrammePort contract (${name})`, () => {
    beforeEach(async () => {
      await harness().reset();
    });

    it('readProgramme answers null for an empty collection', async () => {
      const { port } = harness();

      await expect(port().readProgramme()).resolves.toBeNull();
    });

    it('readProgramme answers the stored record with every field as stored', async () => {
      const { port, seed } = harness();
      await seed([storedRecord({ field_no_factory_reads: 'kept' })]);

      const row = await port().readProgramme();

      expectPlainRow(row);
      expect(row).toStrictEqual(
        storedRecord({ field_no_factory_reads: 'kept' }),
      );
      expect(row!._id).toBeInstanceOf(Types.ObjectId);
      expect(row!.referral_v2_started_at).toBeInstanceOf(Date);
    });

    it('readProgramme answers values the schema would cast as stored, and adds no schema default', async () => {
      const { port, seed } = harness();
      const wrongTypes: Row = {
        _id: oid(0x31),
        friend_purchase_window_days: '30',
        referral_bonus_enabled: 'true',
        referral_bonus_paused: 'true',
        referral_v2_started_at: '2026-10-01T03:00:00.000Z',
      };
      await seed([wrongTypes]);

      const row = await port().readProgramme();

      expectPlainRow(row);
      // No `singleton_key`: the schema default is not filled in.
      expect(row).toStrictEqual(wrongTypes);
    });

    it('readProgramme answers the first stored of two legacy rows, not the lower _id', async () => {
      const { port, seed } = harness();
      await seed([FIRST_STORED, SECOND_STORED_LOWER_ID]);

      const row = await port().readProgramme();

      expectPlainRow(row);
      expect(row).toStrictEqual(FIRST_STORED);
    });

    it('readProgramme reads the store again on every call', async () => {
      const { port, seed, reset } = harness();
      const reader = port();
      await seed([storedRecord()]);
      const first = await reader.readProgramme();

      await reset();
      await seed([storedRecord({ friend_purchase_window_days: 45 })]);
      const second = await reader.readProgramme();
      await reset();
      const third = await reader.readProgramme();

      expect(first?.friend_purchase_window_days).toBe(30);
      expect(second?.friend_purchase_window_days).toBe(45);
      expect(third).toBeNull();
    });

    it('readProgramme writes nothing', async () => {
      const { port, seed, rows } = harness();
      await seed([FIRST_STORED, SECOND_STORED_LOWER_ID]);
      const before = await rows();

      await port().readProgramme();

      expect(await rows()).toStrictEqual(before);
      expect(before).toStrictEqual([FIRST_STORED, SECOND_STORED_LOWER_ID]);
    });

    it('readProgramme takes no argument', () => {
      expect(harness().port().readProgramme).toHaveLength(0);
    });

    it('readProgramme propagates a refused read and never answers null', async () => {
      const h = harness();
      await expect(h.brokenPort().readProgramme()).rejects.toMatchObject(
        h.brokenErrorMatch ?? { code: 2 },
      );
    });
  });
}
