import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { ReferralPort } from './referral.port';

type Row = Record<string, unknown> & { _id: Types.ObjectId };

export type ReferralContractHarness = {
  port(): ReferralPort;
  /** Every read fails on the store (a view that divides by zero on MongoDB). */
  brokenPort(): ReferralPort;
  /** A port built without the programme store, as the helpers build one. */
  withoutProgramme(): ReferralPort;
  reset(): Promise<void>;
  seedVisits(rows: Row[]): Promise<void>;
  seedProgrammes(rows: Row[]): Promise<void>;
};

const id = (n: number) =>
  new Types.ObjectId(`646704a00000000000000${String(n).padStart(3, '0')}`);

const member = id(100);
const other = id(200);
const absent = id(300);
const day = (d: number) =>
  new Date(`2099-01-${String(d).padStart(2, '0')}T03:00:00.000Z`);

/*
 * Funnel rows. Dates sit in 2099 so the TTL index on `expires_at` never takes
 * a row mid-test. The legacy rows were stored without `steps_reached` or
 * `trail`: a hydrated read would fill the schema's `[]` defaults in, and the
 * answer must not have them.
 */
const memberFull: Row = {
  _id: id(1),
  view_id: 'view-a',
  referral_code: 'P4CODE01',
  link_shape: 'ref',
  device: 'android',
  consent_granted: true,
  steps_reached: ['link_opened', 'signup_completed'],
  trail: [{ step: 'signup_completed', at: day(2) }],
  first_seen_at: day(1),
  last_seen_at: day(2),
  converted_user_id: member,
  converted_at: day(2),
  expires_at: day(30),
};
const memberLegacy: Row = {
  _id: id(2),
  view_id: 'view-b',
  referral_code: 'P4CODE02',
  converted_user_id: member,
};
const otherMember: Row = {
  _id: id(3),
  view_id: 'view-c',
  referral_code: 'P4CODE03',
  converted_user_id: other,
};
const memberAsText: Row = {
  _id: id(4),
  view_id: 'view-d',
  referral_code: 'P4CODE04',
  converted_user_id: String(member),
};
const nullConvert: Row = {
  _id: id(5),
  view_id: 'view-a',
  referral_code: 'P4CODE05',
  converted_user_id: null,
};
const anonymousFull: Row = {
  _id: id(6),
  view_id: 'view-a',
  referral_code: 'P4CODE06',
  device: 'web',
  consent_granted: false,
  steps_reached: ['link_opened'],
  trail: [],
  first_seen_at: day(3),
  last_seen_at: day(4),
  expires_at: day(20),
};
const anonymousLegacy: Row = {
  _id: id(7),
  view_id: 'view-a',
  referral_code: 'P4CODE07',
  expires_at: day(25),
};
const anonymousOtherView: Row = {
  _id: id(8),
  view_id: 'view-z',
  referral_code: 'P4CODE08',
  expires_at: day(26),
};

/* Decoys sit on both sides of the answers in store order. */
const VISITS: Row[] = [
  anonymousOtherView,
  memberFull,
  nullConvert,
  anonymousFull,
  otherMember,
  memberLegacy,
  memberAsText,
  anonymousLegacy,
];

const byId = (rows: Row[]) =>
  [...rows].sort((a, b) => String(a._id).localeCompare(String(b._id)));

/** One sortable key per distinct value, so the comparison sees its type. */
const valueKey = (value: unknown) =>
  value === null
    ? 'null'
    : value instanceof Types.ObjectId
      ? `oid:${value.toHexString()}`
      : `${typeof value}:${String(value)}`;

export function describeReferralPortContract(
  name: string,
  harness: ReferralContractHarness,
): void {
  describe(`ReferralPort (${name})`, () => {
    beforeEach(async () => {
      await harness.reset();
    });

    describe('findVisitsConvertedBy', () => {
      it("answers exactly the member's converted rows, lean and plain", async () => {
        await harness.seedVisits(VISITS);
        const rows = await harness.port().findVisitsConvertedBy(member);
        expectPlainRow(rows);
        expect(byId(rows)).toStrictEqual([memberFull, memberLegacy]);
        expect(
          rows.find((r) => String(r._id) === String(memberLegacy._id)),
        ).not.toHaveProperty('steps_reached');
      });

      it('answers no rows for a member with none', async () => {
        await harness.seedVisits(VISITS);
        expect(
          await harness.port().findVisitsConvertedBy(absent),
        ).toStrictEqual([]);
      });

      it('findVisitsConvertedBy propagates the store error', async () => {
        await harness.seedVisits(VISITS);
        await expect(
          harness.brokenPort().findVisitsConvertedBy(member),
        ).rejects.toMatchObject({ name: 'MongoServerError' });
      });
    });

    describe('findAnonymousVisitsOfView', () => {
      it("answers only the view's rows without a converted_user_id field", async () => {
        await harness.seedVisits(VISITS);
        const rows = await harness.port().findAnonymousVisitsOfView('view-a');
        expectPlainRow(rows);
        expect(byId(rows)).toStrictEqual([anonymousFull, anonymousLegacy]);
      });

      it('answers no rows for a view it holds nothing for', async () => {
        await harness.seedVisits(VISITS);
        expect(
          await harness.port().findAnonymousVisitsOfView('view-unknown'),
        ).toStrictEqual([]);
      });

      it('findAnonymousVisitsOfView propagates the store error', async () => {
        await harness.seedVisits(VISITS);
        await expect(
          harness.brokenPort().findAnonymousVisitsOfView('view-a'),
        ).rejects.toMatchObject({ name: 'MongoServerError' });
      });
    });

    describe('listConvertedMemberIds', () => {
      it('answers each stored converted_user_id value once, uncast', async () => {
        await harness.seedVisits(VISITS);
        const ids = await harness.port().listConvertedMemberIds();
        expect(ids.map(valueKey).sort()).toStrictEqual(
          [member, other, String(member), null].map(valueKey).sort(),
        );
      });

      it('answers no ids when no row was converted', async () => {
        await harness.seedVisits([anonymousFull, anonymousOtherView]);
        expect(await harness.port().listConvertedMemberIds()).toStrictEqual([]);
      });

      it('listConvertedMemberIds propagates the store error', async () => {
        await harness.seedVisits(VISITS);
        await expect(
          harness.brokenPort().listConvertedMemberIds(),
        ).rejects.toMatchObject({ name: 'MongoServerError' });
      });
    });

    describe('readProgrammePayoutHold', () => {
      const first: Row = {
        _id: id(50),
        singleton_key: 'referral_programme',
        title_en: 'Fixture programme',
        referral_bonus_enabled: true,
        referral_bonus_paused: true,
      };
      const second: Row = { _id: id(40), referral_bonus_paused: false };

      it('answers null when no programme is stored', async () => {
        expect(await harness.port().readProgrammePayoutHold()).toBeNull();
      });

      it('answers the first stored programme projected to its hold', async () => {
        await harness.seedProgrammes([first, second]);
        const row = await harness.port().readProgrammePayoutHold();
        expectPlainRow(row);
        expect(row).toStrictEqual({
          _id: first._id,
          referral_bonus_paused: true,
        });
      });

      it('answers the id alone for a programme stored without a hold', async () => {
        await harness.seedProgrammes([{ _id: id(51), title_en: 'No hold' }]);
        expect(await harness.port().readProgrammePayoutHold()).toStrictEqual({
          _id: id(51),
        });
      });

      it('answers a stored hold as stored, never cast', async () => {
        await harness.seedProgrammes([
          { _id: id(52), referral_bonus_paused: 'yes' },
        ]);
        expect(await harness.port().readProgrammePayoutHold()).toStrictEqual({
          _id: id(52),
          referral_bonus_paused: 'yes',
        });
      });

      it('readProgrammePayoutHold propagates the store error', async () => {
        await harness.seedProgrammes([first]);
        await expect(
          harness.brokenPort().readProgrammePayoutHold(),
        ).rejects.toMatchObject({ name: 'MongoServerError' });
      });

      it('readProgrammePayoutHold rejects without a programme store', async () => {
        await harness.seedProgrammes([first]);
        await expect(
          harness.withoutProgramme().readProgrammePayoutHold(),
        ).rejects.toBeInstanceOf(TypeError);
      });
    });
  });
}
