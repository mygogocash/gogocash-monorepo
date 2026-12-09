import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { ReferralPort, ReferralVisitStepWrite } from './referral.port';

type Row = Record<string, unknown> & { _id: Types.ObjectId };

export type ReferralContractHarness = {
  port(): ReferralPort;
  /** Every read fails on the store (a view that divides by zero on MongoDB). */
  brokenPort(): ReferralPort;
  brokenErrorMatch?: Record<string, unknown>;
  /** A port built without the programme store, as the helpers build one. */
  withoutProgramme(): ReferralPort;
  /** A port built without the member store (#6467 Part 8). */
  withoutUsers(): ReferralPort;
  reset(): Promise<void>;
  seedVisits(rows: Row[]): Promise<void>;
  seedProgrammes(rows: Row[]): Promise<void>;
  /** Members stored outside the port (#6467 Part 8). */
  seedUsers(rows: Row[]): Promise<void>;
  /**
   * Every member row as stored, read outside the port, in `_id` order and
   * without the `updatedAt` stamp the MongoDB model adds to a write.
   */
  storedUsers(): Promise<Row[]>;
  /**
   * Every funnel row as stored, read outside the port, in `_id` order and
   * without the `updatedAt` stamp the MongoDB model adds to a write (its
   * own spec pins that stamp).
   */
  storedVisits(): Promise<Row[]>;
  /*
   * #6467 Part 6: the rows the funnel writes left in the other stores, read
   * outside the port, in `_id` order.
   */
  storedFunnelDays(): Promise<Row[]>;
  storedLinkOpens(): Promise<Row[]>;
  storedCodeEntries(): Promise<Row[]>;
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
        ).rejects.toMatchObject(
          harness.brokenErrorMatch ?? { name: 'MongoServerError' },
        );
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
        ).rejects.toMatchObject(
          harness.brokenErrorMatch ?? { name: 'MongoServerError' },
        );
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
        ).rejects.toMatchObject(
          harness.brokenErrorMatch ?? { name: 'MongoServerError' },
        );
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
        ).rejects.toMatchObject(
          harness.brokenErrorMatch ?? { name: 'MongoServerError' },
        );
      });

      it('readProgrammePayoutHold rejects without a programme store', async () => {
        await harness.seedProgrammes([first]);
        await expect(
          harness.withoutProgramme().readProgrammePayoutHold(),
        ).rejects.toBeInstanceOf(TypeError);
      });
    });

    describe('addConvertedVisitStep', () => {
      const at = day(9);
      const reached: Row = {
        _id: id(11),
        view_id: 'view-a',
        referral_code: 'P7CODE11',
        steps_reached: ['signup_completed', 'phone_verified'],
        last_seen_at: day(2),
        converted_user_id: member,
      };
      const bare: Row = {
        _id: id(12),
        view_id: 'view-b',
        referral_code: 'P7CODE12',
        converted_user_id: member,
      };
      const rows = [
        anonymousFull,
        reached,
        otherMember,
        memberAsText,
        bare,
        nullConvert,
      ];

      it("adds the step once to the member's rows and stamps their last seen time", async () => {
        await harness.seedVisits(rows);
        await expect(
          harness.port().addConvertedVisitStep(member, 'phone_verified', at),
        ).resolves.toBeUndefined();
        expect(await harness.storedVisits()).toStrictEqual(
          byId([
            anonymousFull,
            { ...reached, last_seen_at: at },
            otherMember,
            memberAsText,
            { ...bare, steps_reached: ['phone_verified'], last_seen_at: at },
            nullConvert,
          ]),
        );
      });

      it('two calls at once leave the step once on each row', async () => {
        await harness.seedVisits(rows);
        await Promise.all([
          harness.port().addConvertedVisitStep(member, 'first_activation', at),
          harness.port().addConvertedVisitStep(member, 'first_activation', at),
        ]);
        const stored = await harness.storedVisits();
        expect(
          stored
            .filter((row) =>
              [String(reached._id), String(bare._id)].includes(String(row._id)),
            )
            .map((row) => row.steps_reached),
        ).toStrictEqual([
          ['signup_completed', 'phone_verified', 'first_activation'],
          ['first_activation'],
        ]);
      });

      it('addConvertedVisitStep propagates the store error', async () => {
        await harness.seedVisits(rows);
        await expect(
          harness
            .brokenPort()
            .addConvertedVisitStep(member, 'phone_verified', at),
        ).rejects.toMatchObject(
          harness.brokenErrorMatch ?? { name: 'MongoServerError' },
        );
        expect(await harness.storedVisits()).toStrictEqual(byId(rows));
      });
    });

    describe('appendConsentedConvertedTrail', () => {
      const at = day(9);
      const entry = { at, step: 'phone_verified' as const };
      const earlier = (d: number) => ({ at: day(d), step: 'link_opened' });
      const consentedFull: Row = {
        _id: id(21),
        view_id: 'view-a',
        referral_code: 'P7CODE21',
        consent_granted: true,
        trail: [earlier(1), earlier(2), earlier(3)],
        converted_user_id: member,
      };
      const consentedBare: Row = {
        _id: id(22),
        view_id: 'view-b',
        referral_code: 'P7CODE22',
        consent_granted: true,
        converted_user_id: member,
      };
      const refused: Row = {
        _id: id(23),
        view_id: 'view-c',
        referral_code: 'P7CODE23',
        consent_granted: false,
        trail: [earlier(1)],
        converted_user_id: member,
      };
      const unanswered: Row = {
        _id: id(24),
        view_id: 'view-d',
        referral_code: 'P7CODE24',
        trail: [],
        converted_user_id: member,
      };
      const othersConsented: Row = {
        _id: id(25),
        view_id: 'view-e',
        referral_code: 'P7CODE25',
        consent_granted: true,
        trail: [],
        converted_user_id: other,
      };
      const textConsented: Row = {
        _id: id(26),
        view_id: 'view-f',
        referral_code: 'P7CODE26',
        consent_granted: true,
        trail: [],
        converted_user_id: String(member),
      };
      const rows = [
        othersConsented,
        consentedFull,
        refused,
        consentedBare,
        unanswered,
        textConsented,
      ];

      it("appends to the member's consented rows only, keeping the last entries", async () => {
        await harness.seedVisits(rows);
        await expect(
          harness.port().appendConsentedConvertedTrail(member, entry, 3),
        ).resolves.toBeUndefined();
        expect(await harness.storedVisits()).toStrictEqual(
          byId([
            othersConsented,
            { ...consentedFull, trail: [earlier(2), earlier(3), entry] },
            refused,
            { ...consentedBare, trail: [entry] },
            unanswered,
            textConsented,
          ]),
        );
      });

      it('two calls at once append both entries under the cap', async () => {
        await harness.seedVisits(rows);
        const second = { at: day(10), step: 'first_activation' as const };
        await Promise.all([
          harness.port().appendConsentedConvertedTrail(member, entry, 3),
          harness.port().appendConsentedConvertedTrail(member, second, 3),
        ]);
        const stored = await harness.storedVisits();
        const trailOf = (row: Row) =>
          stored.find((r) => String(r._id) === String(row._id))?.trail as
            { at: Date; step: string }[] | undefined;
        expect(trailOf(consentedFull)).toHaveLength(3);
        expect(trailOf(consentedFull)?.[0]).toStrictEqual(earlier(3));
        expect(
          [...(trailOf(consentedBare) ?? [])].sort((a, b) =>
            a.step.localeCompare(b.step),
          ),
        ).toStrictEqual([second, entry]);
      });

      it('appendConsentedConvertedTrail propagates the store error', async () => {
        await harness.seedVisits(rows);
        await expect(
          harness.brokenPort().appendConsentedConvertedTrail(member, entry, 3),
        ).rejects.toMatchObject(
          harness.brokenErrorMatch ?? { name: 'MongoServerError' },
        );
        expect(await harness.storedVisits()).toStrictEqual(byId(rows));
      });
    });

    describe('convertAnonymousVisitsOfView', () => {
      const joinedAt = day(5);
      const at = day(6);
      const conversion = { viewId: 'view-a', memberId: member, joinedAt, at };
      const early: Row = {
        _id: id(31),
        view_id: 'view-a',
        referral_code: 'P7CODE31',
        consent_granted: true,
        steps_reached: ['link_opened'],
        first_seen_at: day(1),
        expires_at: day(28),
      };
      const atJoin: Row = {
        _id: id(32),
        view_id: 'view-a',
        referral_code: 'P7CODE32',
        first_seen_at: joinedAt,
      };
      const late: Row = {
        _id: id(33),
        view_id: 'view-a',
        referral_code: 'P7CODE33',
        steps_reached: ['link_opened'],
        first_seen_at: day(7),
        expires_at: day(29),
      };
      const unseen: Row = {
        _id: id(34),
        view_id: 'view-a',
        referral_code: 'P7CODE34',
        expires_at: day(29),
      };
      const nullOnView: Row = {
        _id: id(35),
        view_id: 'view-a',
        referral_code: 'P7CODE35',
        first_seen_at: day(1),
        converted_user_id: null,
      };
      const othersOnView: Row = {
        _id: id(36),
        view_id: 'view-a',
        referral_code: 'P7CODE36',
        first_seen_at: day(1),
        converted_user_id: other,
        converted_at: day(2),
      };
      const otherView: Row = {
        _id: id(37),
        view_id: 'view-z',
        referral_code: 'P7CODE37',
        first_seen_at: day(1),
        expires_at: day(29),
      };
      const textSeen: Row = {
        _id: id(38),
        view_id: 'view-a',
        referral_code: 'P7CODE38',
        first_seen_at: day(1).toISOString(),
      };
      const rows = [
        otherView,
        early,
        late,
        nullOnView,
        atJoin,
        unseen,
        othersOnView,
        textSeen,
      ];
      const untouched = [
        late,
        nullOnView,
        unseen,
        othersOnView,
        otherView,
        textSeen,
      ];

      it('converts the anonymous rows first seen at or before joining, and answers their count', async () => {
        await harness.seedVisits(rows);
        await expect(
          harness.port().convertAnonymousVisitsOfView(conversion),
        ).resolves.toBe(2);
        const { expires_at: _dropped, ...earlyKept } = early;
        expect(await harness.storedVisits()).toStrictEqual(
          byId([
            ...untouched,
            {
              ...earlyKept,
              steps_reached: ['link_opened', 'signup_completed'],
              converted_at: at,
              converted_user_id: member,
            },
            {
              ...atJoin,
              steps_reached: ['signup_completed'],
              converted_at: at,
              converted_user_id: member,
            },
          ]),
        );
      });

      it('answers 0 and writes nothing when no row qualifies', async () => {
        await harness.seedVisits(untouched);
        await expect(
          harness.port().convertAnonymousVisitsOfView(conversion),
        ).resolves.toBe(0);
        expect(await harness.storedVisits()).toStrictEqual(byId(untouched));
      });

      it('two calls at once convert each row once', async () => {
        await harness.seedVisits(rows);
        const answers = await Promise.all([
          harness.port().convertAnonymousVisitsOfView(conversion),
          harness
            .port()
            .convertAnonymousVisitsOfView({ ...conversion, memberId: absent }),
        ]);
        expect(answers[0] + answers[1]).toBe(2);
        const stored = await harness.storedVisits();
        for (const row of [early, atJoin]) {
          const kept = stored.find((r) => String(r._id) === String(row._id));
          expect(kept?.steps_reached).toContain('signup_completed');
          expect([String(member), String(absent)]).toContain(
            String(kept?.converted_user_id),
          );
        }
      });

      it('convertAnonymousVisitsOfView propagates the store error', async () => {
        await harness.seedVisits(rows);
        await expect(
          harness.brokenPort().convertAnonymousVisitsOfView(conversion),
        ).rejects.toMatchObject(
          harness.brokenErrorMatch ?? { name: 'MongoServerError' },
        );
        expect(await harness.storedVisits()).toStrictEqual(byId(rows));
      });
    });

    describe('deleteAnonymousVisitsOfView', () => {
      const rows = VISITS;
      const kept = VISITS.filter(
        (row) => row !== anonymousFull && row !== anonymousLegacy,
      );

      it("deletes the view's rows without a converted_user_id field, and answers their count", async () => {
        await harness.seedVisits(rows);
        await expect(
          harness.port().deleteAnonymousVisitsOfView('view-a'),
        ).resolves.toBe(2);
        expect(await harness.storedVisits()).toStrictEqual(byId(kept));
      });

      it('answers 0 for a view it holds nothing for', async () => {
        await harness.seedVisits(rows);
        await expect(
          harness.port().deleteAnonymousVisitsOfView('view-unknown'),
        ).resolves.toBe(0);
        expect(await harness.storedVisits()).toStrictEqual(byId(rows));
      });

      it('two calls at once delete each row once', async () => {
        await harness.seedVisits(rows);
        const answers = await Promise.all([
          harness.port().deleteAnonymousVisitsOfView('view-a'),
          harness.port().deleteAnonymousVisitsOfView('view-a'),
        ]);
        expect(answers[0] + answers[1]).toBe(2);
        expect(await harness.storedVisits()).toStrictEqual(byId(kept));
      });

      it('deleteAnonymousVisitsOfView propagates the store error', async () => {
        await harness.seedVisits(rows);
        await expect(
          harness.brokenPort().deleteAnonymousVisitsOfView('view-a'),
        ).rejects.toMatchObject(
          harness.brokenErrorMatch ?? { name: 'MongoServerError' },
        );
        expect(await harness.storedVisits()).toStrictEqual(byId(rows));
      });
    });

    describe('deleteVisitsConvertedBy', () => {
      const rows = VISITS;
      const kept = VISITS.filter(
        (row) => row !== memberFull && row !== memberLegacy,
      );

      it("deletes the member's converted rows, and answers their count", async () => {
        await harness.seedVisits(rows);
        await expect(
          harness.port().deleteVisitsConvertedBy(member),
        ).resolves.toBe(2);
        expect(await harness.storedVisits()).toStrictEqual(byId(kept));
      });

      it('answers 0 for a member with no rows', async () => {
        await harness.seedVisits(rows);
        await expect(
          harness.port().deleteVisitsConvertedBy(absent),
        ).resolves.toBe(0);
        expect(await harness.storedVisits()).toStrictEqual(byId(rows));
      });

      it('two calls at once delete each row once', async () => {
        await harness.seedVisits(rows);
        const answers = await Promise.all([
          harness.port().deleteVisitsConvertedBy(member),
          harness.port().deleteVisitsConvertedBy(member),
        ]);
        expect(answers[0] + answers[1]).toBe(2);
        expect(await harness.storedVisits()).toStrictEqual(byId(kept));
      });

      it('deleteVisitsConvertedBy propagates the store error', async () => {
        await harness.seedVisits(rows);
        await expect(
          harness.brokenPort().deleteVisitsConvertedBy(member),
        ).rejects.toMatchObject(
          harness.brokenErrorMatch ?? { name: 'MongoServerError' },
        );
        expect(await harness.storedVisits()).toStrictEqual(byId(rows));
      });
    });

    describe('setReferralCodeIfUnset', () => {
      /*
       * Members as the store holds them. Each carries its own `id_firebase`,
       * which is unique on every user. Without a code means the field is
       * absent, null or empty; the unique index on `referral_code` covers
       * only non-empty text, so those three never collide with each other.
       */
      const withoutField: Row = { _id: id(21), id_firebase: 'p8-fb-21' };
      const withNull: Row = {
        _id: id(22),
        id_firebase: 'p8-fb-22',
        referral_code: null,
      };
      const withEmpty: Row = {
        _id: id(23),
        id_firebase: 'p8-fb-23',
        referral_code: '',
      };
      const withCode: Row = {
        _id: id(24),
        id_firebase: 'p8-fb-24',
        referral_code: 'P8HELD',
      };
      const holder: Row = {
        _id: id(25),
        id_firebase: 'p8-fb-25',
        referral_code: 'P8TAKEN',
      };
      /* Decoys sit on both sides of each member in store order. */
      const users = [withCode, withoutField, holder, withNull, withEmpty];

      it("gives each member stored without a code the code, and answers 'set'", async () => {
        await harness.seedUsers(users);
        const port = harness.port();
        await expect(
          port.setReferralCodeIfUnset(withoutField._id, 'P8NEW1'),
        ).resolves.toBe('set');
        await expect(
          port.setReferralCodeIfUnset(withNull._id, 'P8NEW2'),
        ).resolves.toBe('set');
        await expect(
          port.setReferralCodeIfUnset(withEmpty._id, 'P8NEW3'),
        ).resolves.toBe('set');
        expect(await harness.storedUsers()).toStrictEqual(
          byId([
            withCode,
            { ...withoutField, referral_code: 'P8NEW1' },
            holder,
            { ...withNull, referral_code: 'P8NEW2' },
            { ...withEmpty, referral_code: 'P8NEW3' },
          ]),
        );
      });

      it("answers 'unchanged' and keeps the code of a member who has one", async () => {
        await harness.seedUsers(users);
        await expect(
          harness.port().setReferralCodeIfUnset(withCode._id, 'P8NEW1'),
        ).resolves.toBe('unchanged');
        expect(await harness.storedUsers()).toStrictEqual(byId(users));
      });

      it("answers 'unchanged' and creates no row for an unknown member", async () => {
        await harness.seedUsers(users);
        await expect(
          harness.port().setReferralCodeIfUnset(absent, 'P8NEW1'),
        ).resolves.toBe('unchanged');
        expect(await harness.storedUsers()).toStrictEqual(byId(users));
      });

      it("answers 'duplicate' and writes nothing when another member holds the code", async () => {
        await harness.seedUsers(users);
        await expect(
          harness.port().setReferralCodeIfUnset(withoutField._id, 'P8TAKEN'),
        ).resolves.toBe('duplicate');
        expect(await harness.storedUsers()).toStrictEqual(byId(users));
      });

      it("answers 'unchanged', not 'duplicate', for a member with a code when another holds the candidate", async () => {
        await harness.seedUsers(users);
        await expect(
          harness.port().setReferralCodeIfUnset(withCode._id, 'P8TAKEN'),
        ).resolves.toBe('unchanged');
        expect(await harness.storedUsers()).toStrictEqual(byId(users));
      });

      it("two calls at once for one member set one code: one 'set', one 'unchanged'", async () => {
        await harness.seedUsers(users);
        const answers = await Promise.all([
          harness.port().setReferralCodeIfUnset(withoutField._id, 'P8RACE1'),
          harness.port().setReferralCodeIfUnset(withoutField._id, 'P8RACE2'),
        ]);
        expect([...answers].sort()).toStrictEqual(['set', 'unchanged']);
        const won = answers[0] === 'set' ? 'P8RACE1' : 'P8RACE2';
        expect(await harness.storedUsers()).toStrictEqual(
          byId(
            users.map((row) =>
              row === withoutField ? { ...row, referral_code: won } : row,
            ),
          ),
        );
      });

      it("two members at once with one code: one 'set', one 'duplicate'", async () => {
        await harness.seedUsers(users);
        const answers = await Promise.all([
          harness.port().setReferralCodeIfUnset(withoutField._id, 'P8SAME'),
          harness.port().setReferralCodeIfUnset(withNull._id, 'P8SAME'),
        ]);
        expect([...answers].sort()).toStrictEqual(['duplicate', 'set']);
        const winner = answers[0] === 'set' ? withoutField : withNull;
        expect(await harness.storedUsers()).toStrictEqual(
          byId(
            users.map((row) =>
              row === winner ? { ...row, referral_code: 'P8SAME' } : row,
            ),
          ),
        );
      });

      it('setReferralCodeIfUnset propagates the store error', async () => {
        await harness.seedUsers(users);
        await expect(
          harness
            .brokenPort()
            .setReferralCodeIfUnset(withoutField._id, 'P8NEW1'),
        ).rejects.toMatchObject(
          harness.brokenErrorMatch ?? { name: 'MongoServerError' },
        );
        expect(await harness.storedUsers()).toStrictEqual(byId(users));
      });

      it('setReferralCodeIfUnset rejects without a user store', async () => {
        await harness.seedUsers(users);
        await expect(
          harness
            .withoutUsers()
            .setReferralCodeIfUnset(withoutField._id, 'P8NEW1'),
        ).rejects.toBeInstanceOf(TypeError);
        expect(await harness.storedUsers()).toStrictEqual(byId(users));
      });
    });
    describeFunnelWrites(harness);
  });
}

/*
 * #6467 Part 6: the funnel writes. The stores add fields of their own (the
 * MongoDB schemas stamp `createdAt` and `updatedAt`), so each case compares
 * the fields the funnel owns. A field the write left out must stay out.
 */
const VISIT_FIELDS = [
  'view_id',
  'referral_code',
  'link_shape',
  'device',
  'consent_granted',
  'steps_reached',
  'trail',
  'first_seen_at',
  'last_seen_at',
  'converted_user_id',
  'converted_at',
  'expires_at',
];
const CELL_FIELDS = ['consent_granted', 'day', 'device', 'step', 'count'];
const OPEN_FIELDS = ['referral_code', 'link_shape', 'resolved', 'expires_at'];
const ENTRY_FIELDS = ['user_id', 'typed', 'resolved_inviter_id', 'source'];

function fieldsOf(
  rows: Row[],
  fields: string[],
): Array<Record<string, unknown>> {
  return rows.map((row) =>
    Object.fromEntries(
      fields.filter((field) => field in row).map((f) => [f, row[f]]),
    ),
  );
}

/** Rows that keep their seeded `_id`, compared with it. */
const withIds = (rows: Row[]) => fieldsOf(byId(rows), ['_id', ...VISIT_FIELDS]);

const KEY = { referral_code: 'P6CODE01', view_id: 'view-p6' };
const T1 = day(10);
const T2 = day(11);

function beacon(
  over: Partial<ReferralVisitStepWrite> = {},
): ReferralVisitStepWrite {
  return {
    key: { ...KEY },
    step: 'link_opened',
    consent_granted: false,
    device: 'android',
    at: T1,
    trailCap: null,
    visitor: { expires_at: day(28), first_seen_at: T1, link_shape: 'ref' },
    ...over,
  };
}

/* The same view under another code, and the same code under another view. */
const sameViewOtherCode: Row = {
  _id: id(70),
  view_id: KEY.view_id,
  referral_code: 'P6CODE99',
  device: 'web',
  consent_granted: false,
  steps_reached: ['link_opened'],
  trail: [],
  first_seen_at: day(1),
  last_seen_at: day(1),
  expires_at: day(20),
};
const sameCodeOtherView: Row = {
  ...sameViewOtherCode,
  _id: id(71),
  view_id: 'view-p6-other',
  referral_code: KEY.referral_code,
};
const visitorRecord: Row = {
  _id: id(72),
  ...KEY,
  link_shape: 'ref',
  device: 'web',
  consent_granted: true,
  steps_reached: ['link_opened'],
  trail: [
    { step: 'link_opened', at: day(1) },
    { step: 'inviter_shown', at: day(2) },
  ],
  first_seen_at: day(1),
  last_seen_at: day(2),
  expires_at: day(20),
};
const linkedRecord: Row = {
  _id: id(73),
  ...KEY,
  device: 'ios',
  consent_granted: true,
  steps_reached: ['link_opened', 'signup_completed'],
  trail: [],
  first_seen_at: day(1),
  last_seen_at: day(2),
  converted_user_id: member,
  converted_at: day(2),
};

/* Rows of the member-step writes: one per kind of row the filters split. */
const memberDeclined: Row = {
  _id: id(9),
  view_id: 'view-e',
  referral_code: 'P4CODE09',
  consent_granted: false,
  steps_reached: ['signup_completed'],
  trail: [],
  converted_user_id: member,
};
const otherConsenting: Row = {
  _id: id(10),
  view_id: 'view-f',
  referral_code: 'P4CODE10',
  consent_granted: true,
  trail: [],
  converted_user_id: other,
};
const textConsenting: Row = {
  _id: id(11),
  view_id: 'view-g',
  referral_code: 'P4CODE11',
  consent_granted: true,
  trail: [],
  converted_user_id: String(member),
};
const MEMBER_ROWS: Row[] = [
  ...VISITS,
  memberDeclined,
  otherConsenting,
  textConsenting,
];

const CELL = {
  consent_granted: true,
  day: '2099-01-10',
  device: 'android',
  step: 'link_opened',
};

const cellKey = (row: Record<string, unknown>) =>
  [row.day, row.device, row.step, row.consent_granted].join('|');

function describeFunnelWrites(harness: ReferralContractHarness): void {
  describe('writeVisitStep', () => {
    it('creates one visitor record for a new view and code, and answers null', async () => {
      await harness.seedVisits([sameViewOtherCode, sameCodeOtherView]);
      expect(await harness.port().writeVisitStep(beacon())).toBeNull();
      const created = (await harness.storedVisits()).filter(
        (row) =>
          row.view_id === KEY.view_id &&
          row.referral_code === KEY.referral_code,
      );
      expect(fieldsOf(created, VISIT_FIELDS)).toStrictEqual([
        {
          ...KEY,
          link_shape: 'ref',
          device: 'android',
          consent_granted: false,
          steps_reached: ['link_opened'],
          trail: [],
          first_seen_at: T1,
          last_seen_at: T1,
          expires_at: day(28),
        },
      ]);
      const rest = (await harness.storedVisits()).filter(
        (row) => !created.some((made) => String(made._id) === String(row._id)),
      );
      expect(withIds(rest)).toStrictEqual(
        withIds([sameViewOtherCode, sameCodeOtherView]),
      );
    });

    it("answers a visitor record's steps and rolls its expiry forward, keeping its first sight", async () => {
      await harness.seedVisits([
        { ...visitorRecord, trail: [] },
        sameViewOtherCode,
      ]);
      const port = harness.port();
      const before = await port.writeVisitStep(
        beacon({
          step: 'inviter_shown',
          at: T2,
          visitor: {
            expires_at: day(29),
            first_seen_at: T2,
            link_shape: 'liff_state',
          },
        }),
      );
      expectPlainRow(before);
      expect(before).toStrictEqual({ steps_reached: ['link_opened'] });
      expect(
        await port.writeVisitStep(beacon({ step: 'inviter_shown', at: T2 })),
      ).toStrictEqual({ steps_reached: ['link_opened', 'inviter_shown'] });
      expect(withIds(await harness.storedVisits())).toStrictEqual(
        withIds([
          {
            ...visitorRecord,
            device: 'android',
            consent_granted: false,
            steps_reached: ['link_opened', 'inviter_shown'],
            trail: [],
            last_seen_at: T2,
            expires_at: day(28),
          },
          sameViewOtherCode,
        ]),
      );
    });

    it('appends a timed trail entry only when asked, keeping the last trailCap entries', async () => {
      await harness.seedVisits([visitorRecord]);
      const port = harness.port();
      await port.writeVisitStep(
        beacon({ step: 'consent_shown', consent_granted: true, trailCap: 2 }),
      );
      await port.writeVisitStep(
        beacon({ step: 'consent_accepted', consent_granted: true, at: T2 }),
      );
      const [row] = await harness.storedVisits();
      expect(row.trail).toStrictEqual([
        { step: 'inviter_shown', at: day(2) },
        { step: 'consent_shown', at: T1 },
      ]);
      expect(row.steps_reached).toStrictEqual([
        'link_opened',
        'consent_shown',
        'consent_accepted',
      ]);
    });

    it('writes a linked record without an expiry, and answers its steps', async () => {
      await harness.seedVisits([linkedRecord, sameViewOtherCode]);
      const before = await harness.port().writeVisitStep(
        beacon({
          step: 'consent_shown',
          consent_granted: true,
          trailCap: 50,
        }),
      );
      expectPlainRow(before);
      expect(before).toStrictEqual({
        steps_reached: ['link_opened', 'signup_completed'],
      });
      expect(withIds(await harness.storedVisits())).toStrictEqual(
        withIds([
          {
            ...linkedRecord,
            device: 'android',
            steps_reached: ['link_opened', 'signup_completed', 'consent_shown'],
            trail: [{ step: 'consent_shown', at: T1 }],
            last_seen_at: T1,
          },
          sameViewOtherCode,
        ]),
      );
    });

    it('two first beacons at once make one record, and exactly one answers null', async () => {
      const port = harness.port();
      const answers = await Promise.all([
        port.writeVisitStep(beacon({ step: 'link_opened' })),
        port.writeVisitStep(beacon({ step: 'inviter_shown' })),
      ]);
      expect(answers.filter((answer) => answer === null)).toHaveLength(1);
      const rows = await harness.storedVisits();
      expect(rows).toHaveLength(1);
      expect([...(rows[0].steps_reached as string[])].sort()).toStrictEqual([
        'inviter_shown',
        'link_opened',
      ]);
    });

    it('writeVisitStep propagates the store error', async () => {
      await harness.seedVisits([visitorRecord]);
      await expect(
        harness.brokenPort().writeVisitStep(beacon()),
      ).rejects.toMatchObject(
        harness.brokenErrorMatch ?? { name: 'MongoServerError' },
      );
    });
  });

  /*
   * Part 6's step case, on Part 7's method: a member's row is stepped
   * whatever its consent, and a repeat keeps the step once.
   */
  describe('addConvertedVisitStep, on the member-step rows', () => {
    it("adds the step once to each of the member's rows and stamps their last sight", async () => {
      await harness.seedVisits(MEMBER_ROWS);
      const port = harness.port();
      await port.addConvertedVisitStep(member, 'phone_verified', T1);
      await port.addConvertedVisitStep(member, 'phone_verified', T2);
      expect(withIds(await harness.storedVisits())).toStrictEqual(
        withIds(
          MEMBER_ROWS.map((row) => {
            if (row === memberFull) {
              return {
                ...row,
                steps_reached: [
                  'link_opened',
                  'signup_completed',
                  'phone_verified',
                ],
                last_seen_at: T2,
              };
            }
            if (row === memberLegacy) {
              return {
                ...row,
                steps_reached: ['phone_verified'],
                last_seen_at: T2,
              };
            }
            if (row === memberDeclined) {
              return {
                ...row,
                steps_reached: ['signup_completed', 'phone_verified'],
                last_seen_at: T2,
              };
            }
            return row;
          }),
        ),
      );
    });
  });

  describe('countFunnelStep', () => {
    it('counts a new cell as one, then the same cell up by one', async () => {
      const port = harness.port();
      await port.countFunnelStep({ ...CELL });
      expect(
        fieldsOf(await harness.storedFunnelDays(), CELL_FIELDS),
      ).toStrictEqual([{ ...CELL, count: 1 }]);
      await port.countFunnelStep({ ...CELL });
      expect(
        fieldsOf(await harness.storedFunnelDays(), CELL_FIELDS),
      ).toStrictEqual([{ ...CELL, count: 2 }]);
    });

    it('keeps cells apart by day, device, step and consent', async () => {
      const port = harness.port();
      const cells = [
        CELL,
        { ...CELL, day: '2099-01-11' },
        { ...CELL, device: 'web' },
        { ...CELL, step: 'inviter_shown' },
        { ...CELL, consent_granted: false },
      ];
      for (const cell of cells) await port.countFunnelStep({ ...cell });
      const stored = fieldsOf(await harness.storedFunnelDays(), CELL_FIELDS);
      expect(
        [...stored].sort((a, b) => cellKey(a).localeCompare(cellKey(b))),
      ).toStrictEqual(
        cells
          .map((cell) => ({ ...cell, count: 1 }))
          .sort((a, b) => cellKey(a).localeCompare(cellKey(b))),
      );
    });

    it('two counts of a new cell at once count two', async () => {
      const port = harness.port();
      await Promise.all([
        port.countFunnelStep({ ...CELL }),
        port.countFunnelStep({ ...CELL }),
      ]);
      expect(
        fieldsOf(await harness.storedFunnelDays(), CELL_FIELDS),
      ).toStrictEqual([{ ...CELL, count: 2 }]);
    });

    it('countFunnelStep propagates the store error', async () => {
      await expect(
        harness.brokenPort().countFunnelStep({ ...CELL }),
      ).rejects.toMatchObject(
        harness.brokenErrorMatch ?? { name: 'MongoServerError' },
      );
    });
  });

  describe('recordLinkOpen', () => {
    it('stores one row per open, as given', async () => {
      const port = harness.port();
      const open = {
        referral_code: 'P6CODE01',
        link_shape: 'liff_state',
        resolved: true,
        expires_at: day(28),
      };
      await port.recordLinkOpen({ ...open });
      await port.recordLinkOpen({ ...open, resolved: false });
      expect(
        fieldsOf(await harness.storedLinkOpens(), OPEN_FIELDS),
      ).toStrictEqual([open, { ...open, resolved: false }]);
    });

    it('recordLinkOpen propagates the store error', async () => {
      await expect(
        harness.brokenPort().recordLinkOpen({
          referral_code: 'P6CODE01',
          link_shape: 'ref',
          resolved: true,
          expires_at: day(28),
        }),
      ).rejects.toMatchObject(
        harness.brokenErrorMatch ?? { name: 'MongoServerError' },
      );
    });
  });

  describe('recordCodeEntry', () => {
    it('stores an entry with its resolved inviter', async () => {
      await harness.port().recordCodeEntry({
        resolved_inviter_id: other,
        source: 'signup',
        typed: 'K7M2QX',
        user_id: member,
      });
      expect(
        fieldsOf(await harness.storedCodeEntries(), ENTRY_FIELDS),
      ).toStrictEqual([
        {
          user_id: member,
          typed: 'K7M2QX',
          resolved_inviter_id: other,
          source: 'signup',
        },
      ]);
    });

    it('stores an unresolved entry without an inviter field', async () => {
      await harness.port().recordCodeEntry({
        resolved_inviter_id: null,
        source: 'referral_page',
        typed: 'K7M2QQ',
        user_id: member,
      });
      expect(
        fieldsOf(await harness.storedCodeEntries(), ENTRY_FIELDS),
      ).toStrictEqual([
        { user_id: member, typed: 'K7M2QQ', source: 'referral_page' },
      ]);
    });

    it('recordCodeEntry propagates the store error', async () => {
      await expect(
        harness.brokenPort().recordCodeEntry({
          resolved_inviter_id: null,
          source: 'signup',
          typed: 'K7M2QX',
          user_id: member,
        }),
      ).rejects.toMatchObject(
        harness.brokenErrorMatch ?? { name: 'MongoServerError' },
      );
    });
  });
}
