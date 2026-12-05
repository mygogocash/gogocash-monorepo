import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { ReferralPort, ReferralVisitStepWrite } from './referral.port';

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
  /*
   * #6467 Part 6: the rows the funnel writes left, read outside the port, in
   * `_id` order.
   */
  storedVisits(): Promise<Row[]>;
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
      ).rejects.toMatchObject({ name: 'MongoServerError' });
    });
  });

  describe('markMemberStepReached', () => {
    it("adds the step once to each of the member's rows and stamps their last sight", async () => {
      await harness.seedVisits(MEMBER_ROWS);
      const port = harness.port();
      await port.markMemberStepReached(member, 'phone_verified', T1);
      await port.markMemberStepReached(member, 'phone_verified', T2);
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

    it('markMemberStepReached propagates the store error', async () => {
      await harness.seedVisits(MEMBER_ROWS);
      await expect(
        harness
          .brokenPort()
          .markMemberStepReached(member, 'phone_verified', T1),
      ).rejects.toMatchObject({ name: 'MongoServerError' });
    });
  });

  describe('appendMemberStepTrail', () => {
    it("appends a capped entry only to the member's consenting rows", async () => {
      await harness.seedVisits(MEMBER_ROWS);
      await harness
        .port()
        .appendMemberStepTrail(member, { at: T1, step: 'phone_verified' }, 1);
      expect(withIds(await harness.storedVisits())).toStrictEqual(
        withIds(
          MEMBER_ROWS.map((row) =>
            row === memberFull
              ? { ...row, trail: [{ step: 'phone_verified', at: T1 }] }
              : row,
          ),
        ),
      );
    });

    it('appendMemberStepTrail propagates the store error', async () => {
      await harness.seedVisits(MEMBER_ROWS);
      await expect(
        harness
          .brokenPort()
          .appendMemberStepTrail(
            member,
            { at: T1, step: 'phone_verified' },
            50,
          ),
      ).rejects.toMatchObject({ name: 'MongoServerError' });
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
      ).rejects.toMatchObject({ name: 'MongoServerError' });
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
      ).rejects.toMatchObject({ name: 'MongoServerError' });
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
      ).rejects.toMatchObject({ name: 'MongoServerError' });
    });
  });
}
