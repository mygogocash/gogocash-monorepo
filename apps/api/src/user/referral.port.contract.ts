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
  /** #6467 Part 5: a port built without the claim store. */
  withoutClaims(): ReferralPort;
  reset(): Promise<void>;
  seedVisits(rows: Row[]): Promise<void>;
  seedProgrammes(rows: Row[]): Promise<void>;
  seedClaims(rows: Row[]): Promise<void>;
  /**
   * Every funnel row as stored, read outside the port, in `_id` order and
   * without the `updatedAt` stamp the MongoDB model adds to a write (its
   * own spec pins that stamp).
   */
  storedVisits(): Promise<Row[]>;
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
        ).rejects.toMatchObject({ name: 'MongoServerError' });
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
        ).rejects.toMatchObject({ name: 'MongoServerError' });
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
        ).rejects.toMatchObject({ name: 'MongoServerError' });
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
        ).rejects.toMatchObject({ name: 'MongoServerError' });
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
        ).rejects.toMatchObject({ name: 'MongoServerError' });
        expect(await harness.storedVisits()).toStrictEqual(byId(rows));
      });
    });

    describeClaimAndInvitationReads(harness);
  });
}

/*
 * #6467 Part 5: the claim reads and the nightly job's invitation scan.
 * Each read is checked against decoys on both sides of its filter: the
 * same member stored as text, a present null, a missing field, a status or
 * method just outside the filter.
 */
const friend = id(400);
const inviter = id(500);
const otherInviter = id(600);
const dec = (d: number) =>
  new Date(`2098-12-${String(d).padStart(2, '0')}T03:00:00.000Z`);

const pendingOnFriend: Row = {
  _id: id(21),
  claimant_id: friend,
  inviter_id: inviter,
  masked: 'f***@example.test',
  named_by: 'email',
  status: 'pending',
  createdAt: dec(3),
  updatedAt: dec(3),
};
const approvedAutoOnFriend: Row = {
  _id: id(22),
  claimant_id: friend,
  inviter_id: otherInviter,
  decided_by: 'auto',
  decided_at: dec(4),
  evidence: 'route',
  referral_code: 'P5CODE22',
  status: 'approved',
  createdAt: dec(4),
};
const approvedByAdminOnFriend: Row = {
  _id: id(23),
  claimant_id: friend,
  inviter_id: inviter,
  decided_by: 'admin-p5',
  masked: '+66*****12',
  named_by: 'phone',
  status: 'approved',
  createdAt: dec(5),
};
const rejectedOnFriend: Row = {
  _id: id(24),
  claimant_id: friend,
  inviter_id: inviter,
  masked: 'r***@example.test',
  named_by: 'email',
  status: 'rejected',
  createdAt: dec(6),
};
const friendAsTextPending: Row = {
  _id: id(25),
  claimant_id: String(friend),
  inviter_id: String(inviter),
  masked: 't***@example.test',
  named_by: 'email',
  status: 'pending',
  createdAt: dec(7),
};
const unmatchedByInviter: Row = {
  _id: id(26),
  inviter_id: inviter,
  masked: 'u***@example.test',
  named_by: 'user_id',
  status: 'unmatched',
  createdAt: dec(8),
};
const autoByInviter: Row = {
  _id: id(27),
  claimant_id: other,
  inviter_id: inviter,
  decided_by: 'auto',
  masked: '',
  named_by: '',
  status: 'approved',
  createdAt: dec(9),
};
const undatedByInviter: Row = {
  _id: id(28),
  claimant_id: absent,
  inviter_id: inviter,
  masked: 'n***@example.test',
  named_by: 'email',
};
const otherInviterReport: Row = {
  _id: id(29),
  claimant_id: other,
  inviter_id: otherInviter,
  masked: 'o***@example.test',
  named_by: 'email',
  status: 'pending',
  createdAt: dec(10),
};

/* Decoys sit on both sides of the answers in store order. */
const CLAIMS: Row[] = [
  otherInviterReport,
  undatedByInviter,
  approvedAutoOnFriend,
  friendAsTextPending,
  pendingOnFriend,
  autoByInviter,
  approvedByAdminOnFriend,
  rejectedOnFriend,
  unmatchedByInviter,
];

const project = (row: Row, fields: string[]): Row => {
  const picked: Row = { _id: row._id };
  for (const field of fields) {
    if (field in row) picked[field] = row[field];
  }
  return picked;
};
const REPORT_FIELDS = ['createdAt', 'masked', 'status'];
const APPROVED_FIELDS = ['decided_by', 'evidence', 'inviter_id', 'status'];

/* Funnel rows on both sides of the invitation scan's filter. */
const invitation = (n: number, fields: Record<string, unknown>): Row => ({
  _id: id(n),
  view_id: `view-p5-${n}`,
  ...fields,
});
const invited = invitation(31, {
  referral_code: 'P5CODE31',
  converted_user_id: member,
  first_seen_at: day(1),
});
const invitedAsText = invitation(32, {
  referral_code: 'P5CODE32',
  converted_user_id: String(other),
});
const invitedSecond = invitation(33, {
  referral_code: 'P5CODE33',
  converted_user_id: other,
});
const notConverted = invitation(34, { referral_code: 'P5CODE34' });
const convertedNull = invitation(35, {
  referral_code: 'P5CODE35',
  converted_user_id: null,
});
const emptyCode = invitation(36, {
  referral_code: '',
  converted_user_id: member,
});
const numberCode = invitation(37, {
  referral_code: 37,
  converted_user_id: member,
});
const noCode = invitation(38, { converted_user_id: member });
const INVITATION_ROWS: Row[] = [
  notConverted,
  invited,
  emptyCode,
  invitedAsText,
  convertedNull,
  numberCode,
  invitedSecond,
  noCode,
];
const INVITED = [invited, invitedAsText, invitedSecond];

function describeClaimAndInvitationReads(
  harness: ReferralContractHarness,
): void {
  describe('findConvertedInvitationVisits', () => {
    it('answers the rows that name a code and a convert, lean and plain', async () => {
      await harness.seedVisits(INVITATION_ROWS);
      const rows = await harness.port().findConvertedInvitationVisits(10_000);
      expectPlainRow(rows);
      expect(byId(rows)).toStrictEqual(byId(INVITED));
    });

    it('answers at most the limit, all from the matching rows', async () => {
      await harness.seedVisits(INVITATION_ROWS);
      const rows = await harness.port().findConvertedInvitationVisits(2);
      expect(rows).toHaveLength(2);
      const matching = INVITED.map((row) => String(row._id));
      for (const row of rows) expect(matching).toContain(String(row._id));
    });

    it('answers no rows when no row names a code and a convert', async () => {
      await harness.seedVisits([notConverted, convertedNull, emptyCode]);
      expect(
        await harness.port().findConvertedInvitationVisits(10_000),
      ).toStrictEqual([]);
    });

    it('findConvertedInvitationVisits propagates the store error', async () => {
      await harness.seedVisits(INVITATION_ROWS);
      await expect(
        harness.brokenPort().findConvertedInvitationVisits(10_000),
      ).rejects.toMatchObject({ name: 'MongoServerError' });
    });
  });

  describe('findClaimById', () => {
    it('answers the whole claim, lean and plain', async () => {
      await harness.seedClaims(CLAIMS);
      const row = await harness.port().findClaimById(pendingOnFriend._id);
      expectPlainRow(row);
      expect(row).toStrictEqual(pendingOnFriend);
    });

    it('answers a claim stored without a status as stored, with no default', async () => {
      await harness.seedClaims(CLAIMS);
      const row = await harness.port().findClaimById(undatedByInviter._id);
      expect(row).toStrictEqual(undatedByInviter);
      expect(row).not.toHaveProperty('status');
    });

    it('answers null for an id no claim has', async () => {
      await harness.seedClaims(CLAIMS);
      expect(await harness.port().findClaimById(id(99))).toBeNull();
    });

    it('findClaimById propagates the store error', async () => {
      await harness.seedClaims(CLAIMS);
      await expect(
        harness.brokenPort().findClaimById(pendingOnFriend._id),
      ).rejects.toMatchObject({ name: 'MongoServerError' });
    });

    it('findClaimById rejects without a claim store', async () => {
      await harness.seedClaims(CLAIMS);
      await expect(
        harness.withoutClaims().findClaimById(pendingOnFriend._id),
      ).rejects.toBeInstanceOf(TypeError);
    });
  });

  describe('hasPendingClaimOn', () => {
    it('answers true while a claim on the friend waits as pending', async () => {
      await harness.seedClaims(CLAIMS);
      expect(await harness.port().hasPendingClaimOn(friend)).toBe(true);
    });

    it('answers false when the claims on the friend are decided', async () => {
      await harness.seedClaims([
        approvedAutoOnFriend,
        approvedByAdminOnFriend,
        rejectedOnFriend,
        otherInviterReport,
      ]);
      expect(await harness.port().hasPendingClaimOn(friend)).toBe(false);
    });

    it('answers false when the pending claim holds the friend as text', async () => {
      await harness.seedClaims([friendAsTextPending, otherInviterReport]);
      expect(await harness.port().hasPendingClaimOn(friend)).toBe(false);
    });

    it('hasPendingClaimOn propagates the store error', async () => {
      await harness.seedClaims(CLAIMS);
      await expect(
        harness.brokenPort().hasPendingClaimOn(friend),
      ).rejects.toMatchObject({ name: 'MongoServerError' });
    });

    it('hasPendingClaimOn rejects without a claim store', async () => {
      await expect(
        harness.withoutClaims().hasPendingClaimOn(friend),
      ).rejects.toBeInstanceOf(TypeError);
    });
  });

  describe('listReportsFiledBy', () => {
    /* Newest first; the claim stored without `createdAt` comes last. */
    const reports = [
      unmatchedByInviter,
      rejectedOnFriend,
      approvedByAdminOnFriend,
      pendingOnFriend,
      undatedByInviter,
    ];

    it("answers the inviter's form reports newest first, projected", async () => {
      await harness.seedClaims(CLAIMS);
      const rows = await harness.port().listReportsFiledBy(inviter, 50);
      expectPlainRow(rows);
      expect(rows).toStrictEqual(
        reports.map((row) => project(row, REPORT_FIELDS)),
      );
    });

    it('answers only the newest reports up to the limit', async () => {
      await harness.seedClaims(CLAIMS);
      expect(await harness.port().listReportsFiledBy(inviter, 2)).toStrictEqual(
        reports.slice(0, 2).map((row) => project(row, REPORT_FIELDS)),
      );
    });

    it('answers no rows for an inviter who filed none', async () => {
      await harness.seedClaims(CLAIMS);
      expect(await harness.port().listReportsFiledBy(absent, 50)).toStrictEqual(
        [],
      );
    });

    it('listReportsFiledBy propagates the store error', async () => {
      await harness.seedClaims(CLAIMS);
      await expect(
        harness.brokenPort().listReportsFiledBy(inviter, 50),
      ).rejects.toMatchObject({ name: 'MongoServerError' });
    });

    it('listReportsFiledBy rejects without a claim store', async () => {
      await expect(
        harness.withoutClaims().listReportsFiledBy(inviter, 50),
      ).rejects.toBeInstanceOf(TypeError);
    });
  });

  describe('listApprovedClaimsOn', () => {
    it("answers the friend's approved claims, projected", async () => {
      await harness.seedClaims(CLAIMS);
      const rows = await harness.port().listApprovedClaimsOn(friend);
      expectPlainRow(rows);
      expect(byId(rows)).toStrictEqual(
        [approvedAutoOnFriend, approvedByAdminOnFriend].map((row) =>
          project(row, APPROVED_FIELDS),
        ),
      );
    });

    it('answers no rows for a friend with no approved claim', async () => {
      await harness.seedClaims([
        pendingOnFriend,
        rejectedOnFriend,
        friendAsTextPending,
      ]);
      expect(await harness.port().listApprovedClaimsOn(friend)).toStrictEqual(
        [],
      );
    });

    it('listApprovedClaimsOn propagates the store error', async () => {
      await harness.seedClaims(CLAIMS);
      await expect(
        harness.brokenPort().listApprovedClaimsOn(friend),
      ).rejects.toMatchObject({ name: 'MongoServerError' });
    });

    it('listApprovedClaimsOn rejects without a claim store', async () => {
      await expect(
        harness.withoutClaims().listApprovedClaimsOn(friend),
      ).rejects.toBeInstanceOf(TypeError);
    });
  });
}
